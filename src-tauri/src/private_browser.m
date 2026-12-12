#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <stdbool.h>
#import <stdint.h>
#import <math.h>
#import "browser_archive.h"
#import "browser_tab_sync.h"
#import "browser_secure_proxy.h"
#import <Network/Network.h>
#import "browser_gm_generated.h"
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <Availability.h>
#import <Network/Network.h>
extern uint16_t td_browser_dns_start(uint32_t mode, uint8_t *password, size_t capacity);
extern void td_browser_dns_stop(void);

static NSURL *TDHTTPS(NSString *raw) {
    NSURLComponents *parts=[NSURLComponents componentsWithString:raw];
    if(![parts.scheme.lowercaseString isEqualToString:@"https"] || !parts.host.length ||
       parts.user.length || parts.password.length) return nil;
    return parts.URL;
}
// Accept pasted HTTP links only by upgrading to HTTPS before any network request.
// Never fetch executable packages over plaintext or downgrade a redirect.
static NSURL *TDPackageHTTPS(NSString *raw) {
    if(!raw.length||raw.length>4096)return nil;
    NSURLComponents *parts=[NSURLComponents componentsWithString:raw];
    if(!parts.host.length||parts.user.length||parts.password.length||parts.fragment!=nil)return nil;
    if([parts.scheme.lowercaseString isEqualToString:@"http"]){
        if(parts.port&&parts.port.integerValue!=80)return nil;
        parts.scheme=@"https";parts.port=nil;
    }
    return TDHTTPS(parts.URL.absoluteString?:@"");
}
// Explicit user-requested package download. Separate from the browsing profile:
// no website cookies, credentials, cached authenticated responses or script execution.
@interface TDPackageDownload : NSObject <NSURLSessionDataDelegate>
@property(nonatomic,strong) NSURLSession *session;
@property(nonatomic,strong) NSMutableData *bytes;
@property(nonatomic,assign) NSUInteger limit;
@property(nonatomic,assign) NSUInteger redirects;
@property(nonatomic,copy) void (^completion)(NSData *,NSString *,NSString *);
- (void)start:(NSURL *)url limit:(NSUInteger)limit completion:(void (^)(NSData *,NSString *,NSString *))completion;
- (void)cancel;
- (void)finish:(NSData *)data name:(NSString *)name reason:(NSString *)reason;
@end
@implementation TDPackageDownload
- (void)start:(NSURL *)url limit:(NSUInteger)limit completion:(void (^)(NSData *,NSString *,NSString *))completion {
    self.limit=limit;self.bytes=[NSMutableData data];self.completion=completion;
    if(!TDHTTPS(url.absoluteString)){[self finish:nil name:nil reason:@"redirect"];return;}
    NSURLSessionConfiguration *config=NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.HTTPShouldSetCookies=NO;config.HTTPCookieStorage=nil;config.URLCredentialStorage=nil;config.URLCache=nil;
    config.requestCachePolicy=NSURLRequestReloadIgnoringLocalCacheData;
    config.timeoutIntervalForRequest=30;config.timeoutIntervalForResource=90;
    self.session=[NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:NSOperationQueue.mainQueue];
    NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:url];
    request.HTTPShouldHandleCookies=NO;
    [request setValue:@"application/javascript, text/plain, application/zip, application/octet-stream, application/x-chrome-extension" forHTTPHeaderField:@"Accept"];
    [[self.session dataTaskWithRequest:request] resume];
}
- (void)finish:(NSData *)data name:(NSString *)name reason:(NSString *)reason {
    void (^completion)(NSData *,NSString *,NSString *)=self.completion;self.completion=nil;
    NSURLSession *session=self.session;self.session=nil;[session invalidateAndCancel];self.bytes=nil;
    if(completion)completion(data,name,reason);
}
- (void)cancel {self.completion=nil;[self.session invalidateAndCancel];self.session=nil;self.bytes=nil;}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))handler {
    (void)session;(void)task;(void)response;
    if(!self.completion||++self.redirects>5||!TDHTTPS(request.URL.absoluteString)||![request.HTTPMethod isEqual:@"GET"]){
        handler(nil);[self finish:nil name:nil reason:@"redirect"];return;
    }
    NSMutableURLRequest *clean=[request mutableCopy];clean.HTTPShouldHandleCookies=NO;
    [clean setValue:nil forHTTPHeaderField:@"Cookie"];[clean setValue:nil forHTTPHeaderField:@"Authorization"];[clean setValue:nil forHTTPHeaderField:@"Referer"];
    handler(clean);
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition,NSURLCredential *))handler {
    (void)session;(void)task;
    // Respect system TLS trust evaluation; never send user credentials to package hosts.
    if([challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust])handler(NSURLSessionAuthChallengePerformDefaultHandling,nil);
    else handler(NSURLSessionAuthChallengeCancelAuthenticationChallenge,nil);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))handler {
    (void)session;(void)task;
    NSString *mime=response.MIMEType.lowercaseString;
    if(!self.completion||![response isKindOfClass:NSHTTPURLResponse.class]||!TDHTTPS(response.URL.absoluteString)||
       ((NSHTTPURLResponse *)response).statusCode!=200||[mime isEqual:@"text/html"]||[mime isEqual:@"application/xhtml+xml"]){
        handler(NSURLSessionResponseCancel);[self finish:nil name:nil reason:@"response"];return;
    }
    if(response.expectedContentLength>(int64_t)self.limit){handler(NSURLSessionResponseCancel);[self finish:nil name:nil reason:@"size"];return;}
    handler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    (void)session;(void)task;if(!self.completion)return;
    if(self.bytes.length>self.limit||data.length>self.limit-self.bytes.length){[self finish:nil name:nil reason:@"size"];return;}
    [self.bytes appendData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    (void)session;if(!self.completion)return;
    NSData *data=(!error&&self.bytes.length)?[self.bytes copy]:nil;
    NSString *reason=@"network";
    if([error.domain isEqual:NSURLErrorDomain]){
        if(error.code==NSURLErrorSecureConnectionFailed||error.code==NSURLErrorServerCertificateUntrusted||error.code==NSURLErrorServerCertificateHasBadDate||error.code==NSURLErrorServerCertificateHasUnknownRoot||error.code==NSURLErrorServerCertificateNotYetValid)reason=@"tls";
        else if(error.code==NSURLErrorTimedOut)reason=@"timeout";
        else if(error.code==NSURLErrorCannotFindHost||error.code==NSURLErrorDNSLookupFailed)reason=@"dns";
        else if(error.code==NSURLErrorCannotConnectToHost)reason=@"connect";
    }
    [self finish:data name:task.response.suggestedFilename reason:data?nil:reason];
}
@end

static NSString *TDUserscriptBody(NSString *source) {
    return [NSString stringWithFormat:@"%@\nconst __td=createBrowserRuntime(initial,meta,grants,isExtension?manifest:null);\n"
            @"const {GM_getValue,GM_setValue,GM_deleteValue,GM_listValues,GM_log,GM_info,GM_getValues,GM_setValues,GM_deleteValues,GM_addStyle,GM_xmlhttpRequest,GM_addValueChangeListener,GM_removeValueChangeListener}=__td.legacy;\n"
            @"const GM=__td.GM, chrome=__td.chrome, browser=__td.chrome, TD=__td.TD;\n"
            @"if(cooperative)globalThis.__tdExecutionControl={token:runToken,control:__td.control};\n"
            @"try { await (async function(){\n%@\n})(); await __td.drain(); return __td.finish(); } finally { __td.cancelRequests(); if(globalThis.__tdExecutionControl?.token===runToken)delete globalThis.__tdExecutionControl; }",TD_BROWSER_GM_RUNTIME,source];
}

static const NSUInteger TDMaxTabs=8;
// Recipes are data, never arbitrary executable JavaScript.
static BOOL TDValidRecipe(id steps) {
    if(![steps isKindOfClass:NSArray.class]||[steps count]<1||[steps count]>20)return NO;
    NSUInteger total=0;
    for(id step in steps){
        if(![step isKindOfClass:NSDictionary.class]||[step count]!=2)return NO;
        NSString *kind=step[@"kind"];
        if(![kind isKindOfClass:NSString.class])return NO;
        if([kind isEqual:@"wait"]||[kind isEqual:@"scroll"]){
            BOOL wait=[kind isEqual:@"wait"];id value=step[wait?@"seconds":@"pixels"];
            if(![value isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID())return NO;
            double n=[value doubleValue];if(!isfinite(n)||floor(n)!=n)return NO;
            if(wait){if(n<1||n>120)return NO;total+=(NSUInteger)n;}
            else if(n==0||n< -4000||n>4000)return NO;
        }else if([kind isEqual:@"click"]){
            id selector=step[@"selector"];
            if(![selector isKindOfClass:NSString.class]||![selector stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length||
               [selector length]>250||[selector rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound)return NO;
        }else return NO;
    }
    return total<=600;
}
// Fixed HTTPS provider allowlist. Search preferences never change the recipe's approved origin.
static NSArray<NSDictionary<NSString *,NSString *> *> *TDSearchEngines(void) {
    return @[
      @{@"id":@"google",@"name":@"Google",@"home":@"https://www.google.com/",@"search":@"https://www.google.com/search",@"parameter":@"q"},
      @{@"id":@"duckduckgo",@"name":@"DuckDuckGo",@"home":@"https://duckduckgo.com/",@"search":@"https://duckduckgo.com/",@"parameter":@"q"},
      @{@"id":@"bing",@"name":@"Bing",@"home":@"https://www.bing.com/",@"search":@"https://www.bing.com/search",@"parameter":@"q"},
      @{@"id":@"brave",@"name":@"Brave Search",@"home":@"https://search.brave.com/",@"search":@"https://search.brave.com/search",@"parameter":@"q"},
      @{@"id":@"yahoo",@"name":@"Yahoo",@"home":@"https://search.yahoo.com/",@"search":@"https://search.yahoo.com/search",@"parameter":@"p"},
      @{@"id":@"ecosia",@"name":@"Ecosia",@"home":@"https://www.ecosia.org/",@"search":@"https://www.ecosia.org/search",@"parameter":@"q"}
    ];
}
static NSDictionary<NSString *,NSString *> *TDSearchEngine(NSString *identifier) {
    NSArray *engines=TDSearchEngines();
    for(NSDictionary *engine in engines)if([engine[@"id"] isEqualToString:identifier])return engine;
    return engines.firstObject;
}
static NSURL *TDAddress(NSString *raw,NSString *engineID,BOOL *isSearch) {
    if(isSearch)*isSearch=NO;
    NSString *text=[raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if(!text.length||text.length>2048)return nil;
    NSURL *direct=TDHTTPS(text);if(direct)return direct;
    if([text containsString:@"://"]||[text.lowercaseString hasPrefix:@"javascript:"]||
       [text.lowercaseString hasPrefix:@"data:"]||[text.lowercaseString hasPrefix:@"file:"])return nil;
    if([text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location==NSNotFound){
        NSURL *candidate=TDHTTPS([@"https://" stringByAppendingString:text]);
        if([candidate.host containsString:@"."]||[candidate.host isEqualToString:@"localhost"])return candidate;
    }
    NSDictionary *engine=TDSearchEngine(engineID);
    NSURLComponents *query=[NSURLComponents componentsWithString:engine[@"search"]];
    query.queryItems=@[[NSURLQueryItem queryItemWithName:engine[@"parameter"] value:text]];
    if(isSearch)*isSearch=YES;
    return query.URL;
}
static NSString *TDOrigin(NSURL *url) {
    if(!url || ![url.scheme.lowercaseString isEqualToString:@"https"] || !url.host.length) return @"";
    return [NSString stringWithFormat:@"https://%@:%@",url.host.lowercaseString,url.port?:@443];
}
static WKWebView *TDHostWeb(UIView *view) {
    if([view isKindOfClass:WKWebView.class])return (WKWebView *)view;
    for(UIView *sub in view.subviews){WKWebView *found=TDHostWeb(sub);if(found)return found;}
    return nil;
}
static UIViewController *TDPresenter(void) {
    for(UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if(scene.activationState!=UISceneActivationStateForegroundActive || ![scene isKindOfClass:UIWindowScene.class])continue;
        for(UIWindow *window in ((UIWindowScene *)scene).windows)if(window.isKeyWindow){
            // Embed in the root application controller, never on top of an unrelated modal.
            UIViewController *vc=window.rootViewController;
            if(vc&&!vc.presentedViewController&&!vc.isBeingDismissed)return vc;
        }
    }
    return nil;
}

// A compact native, scrollable settings/history sheet. No web content or IPC in this controller.
@interface TDBrowserList : UITableViewController
@property(nonatomic,copy) NSArray<NSDictionary *> *rows;
@property(nonatomic,copy) NSArray<NSNumber *> *sectionLengths;
@property(nonatomic,copy) NSArray<NSString *> *sectionTitles;
@property(nonatomic,copy) void (^onSelect)(NSUInteger);
@property(nonatomic,copy) void (^onClose)(void);
@end
// Browser-only palette. Do not set WKWebView's interface style or inject site CSS.
static UIColor *TDCyberInk(void){return [UIColor colorWithRed:0.31 green:0.96 blue:1 alpha:1];}
static UIColor *TDCyberBase(void){return [UIColor colorWithRed:0.015 green:0.055 blue:0.075 alpha:1];}
static UIColor *TDCyberPanel(void){return [UIColor colorWithRed:0.025 green:0.12 blue:0.15 alpha:1];}
static UIColor *TDCyberMuted(void){return [UIColor colorWithRed:0.48 green:0.72 blue:0.76 alpha:1];}
static UIColor *TDCyberText(void){return [UIColor colorWithRed:0.89 green:0.98 blue:0.99 alpha:1];}
static void TDCyberOutline(UIView *v,CGFloat radius){
    v.layer.cornerRadius=radius;v.layer.borderWidth=1;v.layer.borderColor=[TDCyberInk() colorWithAlphaComponent:0.48].CGColor;
}
@interface TDCyberBackdrop : UIView
@end
@implementation TDCyberBackdrop
- (void)drawRect:(CGRect)rect {
    (void)rect;
    CGContextRef ctx=UIGraphicsGetCurrentContext();if(!ctx)return;
    CGColorSpaceRef space=CGColorSpaceCreateDeviceRGB();
    NSArray *colors=@[(__bridge id)TDCyberPanel().CGColor,(__bridge id)TDCyberBase().CGColor,(__bridge id)UIColor.blackColor.CGColor];
    CGGradientRef gradient=CGGradientCreateWithColors(space,(__bridge CFArrayRef)colors,NULL);
    CGContextDrawLinearGradient(ctx,gradient,CGPointMake(CGRectGetMaxX(self.bounds),0),CGPointMake(0,CGRectGetMaxY(self.bounds)),0);
    CGGradientRelease(gradient);CGColorSpaceRelease(space);
    CGContextSetFillColorWithColor(ctx,[TDCyberInk() colorWithAlphaComponent:0.10].CGColor);
    for(CGFloat y=4;y<CGRectGetHeight(self.bounds);y+=7)for(CGFloat x=4;x<CGRectGetWidth(self.bounds);x+=7)
        CGContextFillEllipseInRect(ctx,CGRectMake(x,y,1,1));
}
@end
@implementation TDBrowserList
- (void)viewWillAppear:(BOOL)animated {
    [super viewWillAppear:animated];
    UIViewController *owner=self.navigationController?:self;
    [owner.presentationController.containerView setNeedsLayout];
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    CGFloat height=ceil(self.tableView.contentSize.height);
    if(height>0&&fabs(self.preferredContentSize.height-height)>2){
        self.preferredContentSize=CGSizeMake(0,height);
        UIViewController *owner=self.navigationController?:self;
        [owner.presentationController.containerView setNeedsLayout];
    }
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.overrideUserInterfaceStyle=UIUserInterfaceStyleDark;
    self.tableView.backgroundColor=TDCyberBase();self.tableView.separatorColor=[TDCyberInk() colorWithAlphaComponent:0.18];
    self.view.tintColor=TDCyberInk();
    self.tableView.rowHeight=UITableViewAutomaticDimension;
    self.tableView.estimatedRowHeight=64;
    self.tableView.cellLayoutMarginsFollowReadableWidth=YES;
}
- (NSInteger)numberOfSectionsInTableView:(UITableView *)table {(void)table;return self.sectionLengths.count?:1;}
- (NSInteger)tableView:(UITableView *)table numberOfRowsInSection:(NSInteger)section {
    (void)table;return self.sectionLengths.count?[self.sectionLengths[section] integerValue]:self.rows.count;
}
- (NSString *)tableView:(UITableView *)table titleForHeaderInSection:(NSInteger)section {
    (void)table;return section<self.sectionTitles.count?self.sectionTitles[section]:nil;
}
- (NSUInteger)flatIndex:(NSIndexPath *)index {
    NSUInteger row=index.row;
    for(NSUInteger i=0;i<index.section&&i<self.sectionLengths.count;i++)row+=[self.sectionLengths[i] unsignedIntegerValue];
    return row;
}
- (UITableViewCell *)tableView:(UITableView *)table cellForRowAtIndexPath:(NSIndexPath *)index {
    (void)table;
    NSUInteger flat=[self flatIndex:index];NSDictionary *row=self.rows[flat];
    UITableViewCell *cell=[[UITableViewCell alloc] initWithStyle:UITableViewCellStyleSubtitle reuseIdentifier:nil];
    cell.textLabel.text=row[@"title"];cell.textLabel.numberOfLines=0;
    cell.detailTextLabel.text=row[@"detail"];cell.detailTextLabel.numberOfLines=2;
    cell.backgroundColor=TDCyberPanel();cell.textLabel.textColor=TDCyberText();
    cell.detailTextLabel.textColor=TDCyberMuted();
    if([row[@"destructive"] boolValue])cell.textLabel.textColor=UIColor.systemRedColor;
    if([row[@"titleColor"] isKindOfClass:UIColor.class])cell.textLabel.textColor=row[@"titleColor"];
    if([row[@"detailColor"] isKindOfClass:UIColor.class])cell.detailTextLabel.textColor=row[@"detailColor"];
    // Optional symbols are used only by the package manager; other native lists are unchanged.
    if([row[@"icon"] isKindOfClass:NSString.class]){
        UIImageSymbolConfiguration *symbol=[UIImageSymbolConfiguration configurationWithPointSize:20 weight:UIImageSymbolWeightRegular];
        UIImage *image=[UIImage systemImageNamed:row[@"icon"] withConfiguration:symbol];
        UIColor *tint=[row[@"iconColor"] isKindOfClass:UIColor.class]?row[@"iconColor"]:self.view.tintColor;
        if([row[@"disabled"] boolValue]&&!row[@"titleColor"])tint=UIColor.tertiaryLabelColor;
        cell.imageView.image=[image imageWithTintColor:tint renderingMode:UIImageRenderingModeAlwaysOriginal];
    }
    if([row[@"packageRow"] boolValue]){
        cell.textLabel.font=[UIFont preferredFontForTextStyle:UIFontTextStyleBody];
        cell.detailTextLabel.font=[UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
        cell.textLabel.adjustsFontForContentSizeCategory=YES;
        cell.detailTextLabel.adjustsFontForContentSizeCategory=YES;
        cell.detailTextLabel.numberOfLines=0;
        if([row[@"disabled"] boolValue]&&!row[@"titleColor"])cell.textLabel.textColor=UIColor.secondaryLabelColor;
    }
    if(row[@"toggle"]){
        UISwitch *toggle=[UISwitch new];toggle.on=[row[@"toggle"] boolValue];toggle.enabled=![row[@"disabled"] boolValue];
        toggle.onTintColor=self.view.tintColor;
        __weak typeof(self) weakSelf=self;
        NSUInteger selected=flat;
        [toggle addAction:[UIAction actionWithHandler:^(UIAction *action){
            (void)action;TDBrowserList *owner=weakSelf;if(owner.onSelect)owner.onSelect(selected);
        }] forControlEvents:UIControlEventValueChanged];
        cell.accessoryView=toggle;
    }else if(row[@"checked"])cell.accessoryType=[row[@"checked"] boolValue]?UITableViewCellAccessoryCheckmark:UITableViewCellAccessoryNone;
    else if(![row[@"disabled"] boolValue])cell.accessoryType=UITableViewCellAccessoryDisclosureIndicator;
    if([row[@"disabled"] boolValue])cell.selectionStyle=UITableViewCellSelectionStyleNone;
    return cell;
}
- (void)tableView:(UITableView *)table didSelectRowAtIndexPath:(NSIndexPath *)index {
    [table deselectRowAtIndexPath:index animated:YES];
    NSUInteger flat=[self flatIndex:index];
    if(flat<self.rows.count&&![self.rows[flat][@"disabled"] boolValue]&&self.onSelect)self.onSelect(flat);
}
- (void)done {if(self.onClose)self.onClose();}
@end


// All browser-owned panels share one centered, content-sized presentation.
@interface TDCenteredPresentation : UIPresentationController
@property(nonatomic,strong) UIView *shade;
@property(nonatomic,assign) CGRect keyboardFrame;
@end
@implementation TDCenteredPresentation
- (CGRect)frameOfPresentedViewInContainerView {
    UIView *container=self.containerView;
    if(!container)return CGRectZero;
    CGRect area=CGRectInset(UIEdgeInsetsInsetRect(container.bounds,container.safeAreaInsets),16,16);
    if(!CGRectIsEmpty(self.keyboardFrame)){
        CGRect keyboard=[container convertRect:self.keyboardFrame fromView:nil];
        CGRect overlap=CGRectIntersection(area,keyboard);
        if(!CGRectIsNull(overlap)&&CGRectGetWidth(overlap)>CGRectGetWidth(area)*0.6)
            area.size.height=MAX(1,CGRectGetMinY(overlap)-CGRectGetMinY(area)-8);
    }
    CGFloat width=MAX(1,MIN(440,CGRectGetWidth(area)));
    CGFloat cap=MAX(1,MIN(640,CGRectGetHeight(area)*0.85));
    UIViewController *controller=self.presentedViewController;
    UINavigationController *nav=[controller isKindOfClass:UINavigationController.class]?(UINavigationController *)controller:nil;
    UIViewController *content=nav.topViewController?:controller;
    CGFloat height=MIN(520,cap);
    if([content isKindOfClass:TDBrowserList.class]){
        TDBrowserList *list=(TDBrowserList *)content;
        CGFloat estimated=56*list.rows.count+36*MAX((NSUInteger)1,list.sectionLengths.count)+24;
        CGFloat measured=list.preferredContentSize.height;
        if(measured>0&&list.isViewLoaded&&fabs(CGRectGetWidth(list.tableView.bounds)-width)<2)estimated=measured;
        height=estimated+(nav?52:0)+12;
    }else if(content.preferredContentSize.height>0){
        height=content.preferredContentSize.height+(nav?52:0);
    }
    height=MIN(cap,MAX(MIN(180,cap),height));
    return CGRectIntegral(CGRectMake(CGRectGetMidX(area)-width/2,CGRectGetMidY(area)-height/2,width,height));
}
- (BOOL)shouldRemovePresentersView {return NO;}
- (BOOL)shouldPresentInFullscreen {return NO;}
- (UIModalPresentationStyle)adaptivePresentationStyle {return UIModalPresentationNone;}
- (void)presentationTransitionWillBegin {
    UIView *container=self.containerView;
    self.shade=[[UIView alloc] initWithFrame:container.bounds];
    self.shade.backgroundColor=[UIColor colorWithWhite:0 alpha:0.42];
    self.shade.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    self.shade.alpha=0;[container insertSubview:self.shade atIndex:0];
    self.presentedView.layer.cornerRadius=22;self.presentedView.layer.cornerCurve=kCACornerCurveContinuous;
    self.presentedView.layer.borderWidth=1;self.presentedView.layer.borderColor=[TDCyberInk() colorWithAlphaComponent:0.65].CGColor;
    self.presentedView.clipsToBounds=YES;self.presentedView.accessibilityViewIsModal=YES;
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(keyboardChanged:) name:UIKeyboardWillChangeFrameNotification object:nil];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(keyboardChanged:) name:UIKeyboardWillHideNotification object:nil];
    id<UIViewControllerTransitionCoordinator> coordinator=self.presentedViewController.transitionCoordinator;
    if(coordinator)[coordinator animateAlongsideTransition:^(id<UIViewControllerTransitionCoordinatorContext> context){self.shade.alpha=1;} completion:nil];
    else self.shade.alpha=1;
}
- (void)keyboardChanged:(NSNotification *)note {
    self.keyboardFrame=[note.name isEqual:UIKeyboardWillHideNotification]?CGRectZero:[note.userInfo[UIKeyboardFrameEndUserInfoKey] CGRectValue];
    [self.containerView setNeedsLayout];
    NSTimeInterval duration=[note.userInfo[UIKeyboardAnimationDurationUserInfoKey] doubleValue];
    [UIView animateWithDuration:duration animations:^{[self.containerView layoutIfNeeded];}];
}
- (void)containerViewWillLayoutSubviews {
    [super containerViewWillLayoutSubviews];
    self.shade.frame=self.containerView.bounds;
    self.presentedView.frame=self.frameOfPresentedViewInContainerView;
}
- (void)preferredContentSizeDidChangeForChildContentContainer:(id<UIContentContainer>)container {
    [super preferredContentSizeDidChangeForChildContentContainer:container];
    [self.containerView setNeedsLayout];
}
- (void)presentationTransitionDidEnd:(BOOL)completed {
    if(!completed){[self.shade removeFromSuperview];[[NSNotificationCenter defaultCenter] removeObserver:self];}
}
- (void)dismissalTransitionWillBegin {
    id<UIViewControllerTransitionCoordinator> coordinator=self.presentedViewController.transitionCoordinator;
    if(coordinator)[coordinator animateAlongsideTransition:^(id<UIViewControllerTransitionCoordinatorContext> context){self.shade.alpha=0;} completion:nil];
    else self.shade.alpha=0;
}
- (void)dismissalTransitionDidEnd:(BOOL)completed {
    if(completed){[self.shade removeFromSuperview];[[NSNotificationCenter defaultCenter] removeObserver:self];}
    else self.shade.alpha=1;
}
- (void)dealloc {[[NSNotificationCenter defaultCenter] removeObserver:self];}
@end
@interface TDCenteredAnimator : NSObject <UIViewControllerAnimatedTransitioning>
@property(nonatomic,assign) BOOL presenting;
@end
@implementation TDCenteredAnimator
- (NSTimeInterval)transitionDuration:(id<UIViewControllerContextTransitioning>)context {(void)context;return UIAccessibilityIsReduceMotionEnabled()?0.15:0.22;}
- (void)animateTransition:(id<UIViewControllerContextTransitioning>)context {
    BOOL showing=self.presenting;
    UIViewController *controller=[context viewControllerForKey:showing?UITransitionContextToViewControllerKey:UITransitionContextFromViewControllerKey];
    UIView *view=[context viewForKey:showing?UITransitionContextToViewKey:UITransitionContextFromViewKey]?:controller.view;
    if(showing){view.frame=[context finalFrameForViewController:controller];[context.containerView addSubview:view];view.alpha=0;}
    [UIView animateWithDuration:[self transitionDuration:context] animations:^{view.alpha=showing?1:0;} completion:^(BOOL finished){
        (void)finished;BOOL cancelled=context.transitionWasCancelled;
        if(cancelled){view.alpha=1;if(showing)[view removeFromSuperview];}
        else if(!showing)[view removeFromSuperview];
        [context completeTransition:!cancelled];
    }];
}
@end
@interface TDCenteredTransition : NSObject <UIViewControllerTransitioningDelegate>
+ (instancetype)shared;
@end
@implementation TDCenteredTransition
+ (instancetype)shared {static TDCenteredTransition *delegate;static dispatch_once_t once;dispatch_once(&once,^{delegate=[self new];});return delegate;}
- (UIPresentationController *)presentationControllerForPresentedViewController:(UIViewController *)presented presentingViewController:(UIViewController *)presenting sourceViewController:(UIViewController *)source {
    (void)source;return [[TDCenteredPresentation alloc] initWithPresentedViewController:presented presentingViewController:presenting];
}
- (id<UIViewControllerAnimatedTransitioning>)animationControllerForPresentedController:(UIViewController *)presented presentingController:(UIViewController *)presenting sourceController:(UIViewController *)source {
    (void)presented;(void)presenting;(void)source;TDCenteredAnimator *a=[TDCenteredAnimator new];a.presenting=YES;return a;
}
- (id<UIViewControllerAnimatedTransitioning>)animationControllerForDismissedController:(UIViewController *)dismissed {
    (void)dismissed;TDCenteredAnimator *a=[TDCenteredAnimator new];a.presenting=NO;return a;
}
@end

// Data-only menu actions; no private UIKit action handler access.
@interface TDMenuAction : NSObject
@property(nonatomic,copy) NSString *title;
@property(nonatomic,copy) NSString *icon;
@property(nonatomic,assign) UIAlertActionStyle style;
@property(nonatomic,assign) BOOL enabled;
@property(nonatomic,copy) void (^handler)(TDMenuAction *);
+ (instancetype)actionWithTitle:(NSString *)title icon:(NSString *)icon style:(UIAlertActionStyle)style handler:(void (^)(TDMenuAction *))handler;
@end
@implementation TDMenuAction
+ (instancetype)actionWithTitle:(NSString *)title icon:(NSString *)icon style:(UIAlertActionStyle)style handler:(void (^)(TDMenuAction *))handler {
    TDMenuAction *action=[self new];action.title=title;action.icon=icon;action.style=style;action.enabled=YES;action.handler=handler;return action;
}
@end
@interface TDMenu : NSObject
@property(nonatomic,copy) NSString *title;
@property(nonatomic,copy) NSString *message;
@property(nonatomic,strong) NSMutableArray<TDMenuAction *> *actions;
+ (instancetype)menuWithTitle:(NSString *)title message:(NSString *)message;
- (void)addAction:(TDMenuAction *)action;
@end
@implementation TDMenu
+ (instancetype)menuWithTitle:(NSString *)title message:(NSString *)message {
    TDMenu *menu=[self new];menu.title=title;menu.message=message;menu.actions=[NSMutableArray array];return menu;
}
- (void)addAction:(TDMenuAction *)action {[self.actions addObject:action];}
@end

// Local, deterministic diagnostics. Never execute imported user code or use account storage.
static BOOL TDRunRuleSelfTest(void);
@interface TDPackageSelfTest : TDBrowserList <WKNavigationDelegate>
@property(nonatomic,assign) BOOL vi;
@property(nonatomic,assign) BOOL testing;
@property(nonatomic,assign) NSUInteger generation;
@property(nonatomic,assign) NSUInteger phase;
@property(nonatomic,strong) WKWebView *probe;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *results;
@property(nonatomic,strong) NSURL *fixtureDirectory;
@property(nonatomic,strong) id testController;
@property(nonatomic,strong) id testContext;
- (void)beginTest;
- (void)finishTest;
- (void)refreshReport;
- (void)record:(NSString *)name status:(NSString *)status detail:(NSString *)detail;
- (void)runScriptTests;
- (void)runExtensionTests;
- (void)runNativeCSS:(NSDictionary *)files;
- (void)checkCSS:(NSUInteger)attempt generation:(NSUInteger)generation;
@end
@implementation TDPackageSelfTest
- (NSString *)tr:(NSString *)vi en:(NSString *)en {return self.vi?vi:en;}
- (void)viewDidLoad {
    [super viewDidLoad];self.title=[self tr:@"Kiểm thử tiện ích" en:@"Package diagnostics"];
    self.results=[NSMutableArray array];
    __weak typeof(self) weakSelf=self;
    self.onSelect=^(NSUInteger i){
        TDPackageSelfTest *o=weakSelf;if(!o)return;
        if(i==0){if(!o.testing)[o beginTest];}
        else if(i==1&&o.results.count){
            NSMutableArray *lines=[NSMutableArray arrayWithObject:@"TeleDrive · Package diagnostics"];
            [lines addObject:[NSString stringWithFormat:@"iOS %@",UIDevice.currentDevice.systemVersion]];
            for(NSDictionary *r in o.results)[lines addObject:[NSString stringWithFormat:@"%@ · %@ · %@",r[@"title"],r[@"status"],r[@"message"]]];
            UIPasteboard.generalPasteboard.string=[lines componentsJoinedByString:@"\n"];
        }
    };
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(interrupted:) name:UIApplicationDidEnterBackgroundNotification object:nil];
    [self refreshReport];
}
- (void)viewDidDisappear:(BOOL)animated {
    [super viewDidDisappear:animated];
    if(self.testing)[self finishTest];
}
- (void)dealloc {[[NSNotificationCenter defaultCenter] removeObserver:self];}
- (void)interrupted:(NSNotification *)note {(void)note;if(self.testing){[self record:@"Session" status:@"SKIP" detail:[self tr:@"Ứng dụng đã xuống nền." en:@"App entered background."]];[self finishTest];}}
- (void)refreshReport {
    NSMutableArray *rows=[NSMutableArray array],*lengths=[NSMutableArray array],*titles=[NSMutableArray array];
    [titles addObject:[self tr:@"Kiểm thử" en:@"Test"]];[lengths addObject:@2];
    [rows addObject:@{@"title":self.testing?[self tr:@"Đang kiểm thử…" en:@"Testing…"]:[self tr:@"Chạy toàn bộ kiểm thử" en:@"Run all tests"],@"icon":@"play.circle",@"iconColor":UIColor.systemGreenColor,@"packageRow":@YES,@"disabled":@(self.testing)}];
    [rows addObject:@{@"title":[self tr:@"Sao chép báo cáo" en:@"Copy report"],@"icon":@"doc.on.doc",@"packageRow":@YES,@"disabled":@(self.results.count==0||self.testing)}];
    [titles addObject:[self tr:@"Tổng quan" en:@"Overview"]];[lengths addObject:@2];
    NSUInteger pass=0,fail=0,skip=0;for(NSDictionary *result in self.results){if([result[@"status"] isEqual:@"PASS"])pass++;else if([result[@"status"] isEqual:@"FAIL"])fail++;else skip++;}
    [rows addObject:@{@"title":[NSString stringWithFormat:@"%lu PASS · %lu FAIL · %lu SKIP",(unsigned long)pass,(unsigned long)fail,(unsigned long)skip],@"titleColor":fail?UIColor.systemRedColor:skip?UIColor.systemOrangeColor:UIColor.systemGreenColor,@"icon":@"chart.bar",@"packageRow":@YES,@"disabled":@YES}];
    [rows addObject:@{@"title":[self tr:@"Kiểm thử nội bộ" en:@"Local fixture"],@"detail":[self tr:@"Không dùng mạng hoặc sửa tab hiện có." en:@"No network or existing tab changes."],@"packageRow":@YES,@"disabled":@YES}];
    [titles addObject:[self tr:@"Kết quả chi tiết" en:@"Detailed results"]];[lengths addObject:@(MAX((NSUInteger)1,self.results.count))];
    for(NSDictionary *result in self.results){
        BOOL passed=[result[@"status"] isEqual:@"PASS"],failed=[result[@"status"] isEqual:@"FAIL"];
        UIColor *color=passed?UIColor.systemGreenColor:failed?UIColor.systemRedColor:UIColor.systemOrangeColor;
        [rows addObject:@{@"title":[NSString stringWithFormat:@"%@ · %@",result[@"status"],result[@"title"]],@"detail":result[@"message"],@"titleColor":color,@"icon":passed?@"checkmark.circle":failed?@"xmark.circle":@"minus.circle",@"iconColor":color,@"packageRow":@YES,@"disabled":@YES}];
    }
    if(!self.results.count)[rows addObject:@{@"title":[self tr:@"Chưa có kết quả" en:@"No results yet"],@"packageRow":@YES,@"disabled":@YES}];
    self.rows=rows;self.sectionLengths=lengths;self.sectionTitles=titles;[self.tableView reloadData];
}
- (void)record:(NSString *)name status:(NSString *)status detail:(NSString *)detail {
    [self.results addObject:@{@"title":name,@"status":status,@"message":detail?:@""}];[self refreshReport];
}
- (void)finishTest {
    self.generation++;self.testing=NO;self.phase=0;
    NSArray *expected=@[@"1 · Userscript / DOM",@"2 · GM API / storage / CSS",@"3A · ZIP / CRX",@"3B · Extension JS",@"3C · WebKit CSS",@"3D · CSS apply"];
    for(NSString *name in expected){
        BOOL found=NO;for(NSDictionary *r in self.results)if([r[@"title"] hasPrefix:name]){found=YES;break;}
        if(!found)[self.results addObject:@{@"title":name,@"status":@"SKIP",@"message":[self tr:@"Chưa thực hiện." en:@"Not executed."]}];
    }
    self.probe.navigationDelegate=nil;[self.probe stopLoading];[self.probe removeFromSuperview];self.probe=nil;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        if(self.testController&&self.testContext)[(WKWebExtensionController *)self.testController unloadExtensionContext:self.testContext error:NULL];
    }
#endif
    self.testContext=nil;self.testController=nil;
    if(self.fixtureDirectory)[NSFileManager.defaultManager removeItemAtURL:self.fixtureDirectory error:NULL];
    self.fixtureDirectory=nil;[self refreshReport];
}
- (void)beginTest {
    if(self.testing||UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
    [self.results removeAllObjects];self.testing=YES;NSUInteger token=++self.generation;self.phase=1;
    BOOL rulePass=TDRunRuleSelfTest();[self record:@"0 · Userscript URL rules" status:rulePass?@"PASS":@"FAIL" detail:rulePass?[self tr:@"Kiểm tra phạm vi, đường dẫn và quy tắc loại trừ đúng." en:@"Origin, path and exclusion checks passed."]:[self tr:@"Quy tắc phạm vi không đúng." en:@"Scope rule check failed."]];
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];config.websiteDataStore=WKWebsiteDataStore.nonPersistentDataStore;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        WKWebExtensionControllerConfiguration *extensionConfig=[WKWebExtensionControllerConfiguration nonPersistentConfiguration];
        extensionConfig.defaultWebsiteDataStore=config.websiteDataStore;
        self.testController=[[WKWebExtensionController alloc] initWithConfiguration:extensionConfig];
        config.webExtensionController=self.testController;
    }
#endif
    self.probe=[[WKWebView alloc] initWithFrame:CGRectMake(0,0,1,1) configuration:config];
    self.probe.navigationDelegate=self;self.probe.userInteractionEnabled=NO;self.probe.alpha=0.01;
    [self.view addSubview:self.probe];[self refreshReport];
    // No remote URL request: load constant HTML with a synthetic base, disallow subresources.
    [self.probe loadHTMLString:@"<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\"><div id='td-probe'>fixture</div>" baseURL:[NSURL URLWithString:@"https://teledrive-selftest.invalid/"]];
    __weak typeof(self) weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        TDPackageSelfTest *o=weakSelf;if(o.testing&&o.generation==token){[o record:@"Session" status:@"FAIL" detail:[o tr:@"Hết thời gian chờ (30 giây)." en:@"Timed out (30 seconds)."]];[o finishTest];}
    });
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
    NSURL *url=action.request.URL;
    BOOL local=[url.absoluteString isEqual:@"about:blank"]||[url.absoluteString isEqual:@"https://teledrive-selftest.invalid/"];
    handler(web==self.probe&&local?WKNavigationActionPolicyAllow:WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)nav {
    (void)nav;if(!self.testing||web!=self.probe)return;
    if(self.phase==1){self.phase=2;[self runScriptTests];}
    else if(self.phase==3){self.phase=4;[self checkCSS:0 generation:self.generation];}
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)nav withError:(NSError *)error {
    (void)nav;if(web!=self.probe||!self.testing)return;
    [self record:@"WebKit" status:@"FAIL" detail:error.localizedDescription];[self finishTest];
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {[self webView:web didFailNavigation:nav withError:error];}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {if(web==self.probe&&self.testing){[self record:@"WebKit" status:@"FAIL" detail:[self tr:@"Tiến trình WebKit kết thúc." en:@"WebKit process terminated."]];[self finishTest];}}
- (void)runScriptTests {
    NSUInteger token=self.generation;__weak typeof(self) weakSelf=self;
    NSString *source=@"document.getElementById('td-probe').textContent='Userscript PASS';";
    NSDictionary *args=@{@"initial":@{},@"meta":@{},@"grants":@[],@"isExtension":@NO,@"manifest":@{},@"cooperative":@NO,@"runToken":@"selftest-1"};
    WKContentWorld *world=[WKContentWorld worldWithName:@"TeleDriveSelfTest"];
    [self.probe callAsyncJavaScript:TDUserscriptBody(source) arguments:args inFrame:nil inContentWorld:world completionHandler:^(id value,NSError *error){
        TDPackageSelfTest *o=weakSelf;if(!o.testing||o.generation!=token)return;
        [o.probe evaluateJavaScript:@"document.getElementById('td-probe').textContent" completionHandler:^(id text,NSError *domError){
            TDPackageSelfTest *p=weakSelf;if(!p.testing||p.generation!=token)return;
            BOOL pass=!error&&!domError&&[value isKindOfClass:NSString.class]&&[text isEqual:@"Userscript PASS"];
            [p record:@"1 · Userscript / DOM" status:pass?@"PASS":@"FAIL" detail:pass?[p tr:@"Mã chạy trong WKContentWorld, DOM đổi đúng." en:@"Isolated script executed and DOM changed."]:(error.localizedDescription?:domError.localizedDescription?:@"DOM mismatch")];
            NSDictionary *args2=@{@"initial":@{},@"meta":@{@"name":@"Self test"},@"grants":@[@"GM_setValue",@"GM_getValue",@"GM_log",@"GM.addStyle",@"GM.setValue"],@"isExtension":@NO,@"manifest":@{},@"cooperative":@NO,@"runToken":@"selftest-2"};
            NSString *source2=@"GM_setValue('count',7); if(GM_getValue('count')!==7)throw Error('GM read'); await GM.setValue('async',9); await GM.addStyle('#td-probe{font-weight:700}'); GM_log('ok');";
            [p.probe callAsyncJavaScript:TDUserscriptBody(source2) arguments:args2 inFrame:nil inContentWorld:world completionHandler:^(id result,NSError *gmError){
                TDPackageSelfTest *q=weakSelf;if(!q.testing||q.generation!=token)return;
                NSData *data=[result isKindOfClass:NSString.class]?[result dataUsingEncoding:NSUTF8StringEncoding]:nil;
                id obj=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
                BOOL stored=!gmError&&[obj isKindOfClass:NSDictionary.class]&&[obj[@"values"] isEqual:@{@"count":@7,@"async":@9}]&&[obj[@"logs"] isEqual:@[@"ok"]];
                [q.probe evaluateJavaScript:@"getComputedStyle(document.getElementById('td-probe')).fontWeight" completionHandler:^(id weight,NSError *styleError){
                    TDPackageSelfTest *r=weakSelf;if(!r.testing||r.generation!=token)return;
                    BOOL ok=stored&&!styleError&&[weight isEqual:@"700"];
                    [r record:@"2 · GM API / storage / CSS" status:ok?@"PASS":@"FAIL" detail:ok?[r tr:@"Đọc/ghi GM, Promise, log và CSS đúng." en:@"GM storage, promise, log and CSS verified."]:(gmError.localizedDescription?:styleError.localizedDescription?:@"GM result mismatch")];
                    [r runExtensionTests];
                }];
            }];
        }];
    }];
}
- (void)runExtensionTests {
    NSUInteger token=self.generation;__weak typeof(self) weakSelf=self;
    NSData *zip=[[NSData alloc] initWithBase64EncodedString:@"UEsDBBQAAAAAAAAAAACBeCllnwAAAJ8AAAANAAAAbWFuaWZlc3QuanNvbnsibWFuaWZlc3RfdmVyc2lvbiI6MywibmFtZSI6IlRlbGVEcml2ZSBTZWxmIFRlc3QiLCJ2ZXJzaW9uIjoiMS4wIiwiY29udGVudF9zY3JpcHRzIjpbeyJtYXRjaGVzIjpbImh0dHBzOi8vdGVsZWRyaXZlLXNlbGZ0ZXN0LmludmFsaWQvKiJdLCJjc3MiOlsidGVzdC5jc3MiXX1dfVBLAwQUAAAAAAAAAAAA/Zn/fDEAAAAxAAAACAAAAHRlc3QuY3NzI3RkLXByb2JlIHsgY29sb3I6IHJnYigxMiwgMTIzLCA0NSkgIWltcG9ydGFudDsgfVBLAQIUABQAAAAAAAAAAACBeCllnwAAAJ8AAAANAAAAAAAAAAAAAAAAAAAAAABtYW5pZmVzdC5qc29uUEsBAhQAFAAAAAAAAAAAAP2Z/3wxAAAAMQAAAAgAAAAAAAAAAAAAAAAAygAAAHRlc3QuY3NzUEsFBgAAAAACAAIAcQAAACEBAAAAAA==" options:0];
    NSData *crx=[[NSData alloc] initWithBase64EncodedString:@"Q3IyNAMAAAAAAAAAUEsDBBQAAAAAAAAAAAA3tQTXugAAALoAAAANAAAAbWFuaWZlc3QuanNvbnsibWFuaWZlc3RfdmVyc2lvbiI6MywibmFtZSI6IlRlbGVEcml2ZSBKUyBTZWxmIFRlc3QiLCJ2ZXJzaW9uIjoiMS4wIiwicGVybWlzc2lvbnMiOlsic3RvcmFnZSJdLCJjb250ZW50X3NjcmlwdHMiOlt7Im1hdGNoZXMiOlsiaHR0cHM6Ly90ZWxlZHJpdmUtc2VsZnRlc3QuaW52YWxpZC8qIl0sImpzIjpbInRlc3QuanMiXX1dfVBLAwQUAAAAAAAAAAAANTgH7AoBAAAKAQAABwAAAHRlc3QuanNhd2FpdCBjaHJvbWUuc3RvcmFnZS5sb2NhbC5zZXQoe3Byb2JlOjMzfSk7IGNvbnN0IHN0b3JlZD1hd2FpdCBjaHJvbWUuc3RvcmFnZS5sb2NhbC5nZXQoJ3Byb2JlJyk7IGlmKHN0b3JlZC5wcm9iZSE9PTMzfHxjaHJvbWUucnVudGltZS5nZXRNYW5pZmVzdCgpLm5hbWUhPT0nVGVsZURyaXZlIEpTIFNlbGYgVGVzdCcpdGhyb3cgRXJyb3IoJ3N0b3JhZ2UnKTsgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3RkLXByb2JlJykuZGF0YXNldC5leHRlbnNpb249J3Bhc3MnO1BLAQIUABQAAAAAAAAAAAA3tQTXugAAALoAAAANAAAAAAAAAAAAAAAAAAAAAABtYW5pZmVzdC5qc29uUEsBAhQAFAAAAAAAAAAAADU4B+wKAQAACgEAAAcAAAAAAAAAAAAAAAAA5QAAAHRlc3QuanNQSwUGAAAAAAIAAgBwAAAAFAIAAAAA" options:0];
    NSDictionary *css=TDUnpackBrowserArchive(zip),*js=TDUnpackBrowserArchive(crx);
    BOOL zipOK=css[@"manifest.json"]&&css[@"test.css"],crxOK=js[@"manifest.json"]&&js[@"test.js"];
    [self record:@"3A · ZIP / CRX" status:zipOK&&crxOK?@"PASS":@"FAIL" detail:[NSString stringWithFormat:@"ZIP %@ · CRX %@",zipOK?@"PASS":@"FAIL",crxOK?@"PASS":@"FAIL"]];
    if(!crxOK){[self record:@"3B · Extension JS" status:@"SKIP" detail:@"CRX fixture failed"];[self runNativeCSS:css];return;}
    id manifest=[NSJSONSerialization JSONObjectWithData:js[@"manifest.json"] options:0 error:NULL];
    NSString *source=[[NSString alloc] initWithData:js[@"test.js"] encoding:NSUTF8StringEncoding];
    if(![manifest isKindOfClass:NSDictionary.class]||!source.length){[self record:@"3B · Extension JS" status:@"FAIL" detail:@"Invalid fixture"];[self runNativeCSS:css];return;}
    [self.probe callAsyncJavaScript:TDUserscriptBody(source) arguments:@{@"initial":@{},@"meta":@{},@"grants":@[],@"isExtension":@YES,@"manifest":manifest,@"cooperative":@NO,@"runToken":@"selftest-3"} inFrame:nil inContentWorld:[WKContentWorld worldWithName:@"TeleDriveSelfTestExtension"] completionHandler:^(id value,NSError *error){
        TDPackageSelfTest *o=weakSelf;if(!o.testing||o.generation!=token)return;
        NSData *data=[value isKindOfClass:NSString.class]?[value dataUsingEncoding:NSUTF8StringEncoding]:nil;
        id obj=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
        BOOL stored=!error&&[obj isKindOfClass:NSDictionary.class]&&[obj[@"values"] isEqual:@{@"probe":@33}];
        [o.probe evaluateJavaScript:@"document.getElementById('td-probe').dataset.extension" completionHandler:^(id marker,NSError *domError){
            TDPackageSelfTest *p=weakSelf;if(!p.testing||p.generation!=token)return;
            BOOL pass=stored&&!domError&&[marker isEqual:@"pass"];
            [p record:@"3B · Extension JS" status:pass?@"PASS":@"FAIL" detail:pass?[p tr:@"chrome.storage, manifest và DOM đúng." en:@"Chrome storage, manifest and DOM verified."]:(error.localizedDescription?:domError.localizedDescription?:@"Extension JS mismatch")];
            [p runNativeCSS:css];
        }];
    }];
}
- (void)runNativeCSS:(NSDictionary *)files {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        if(!self.testController||!files[@"manifest.json"]||!files[@"test.css"]){[self record:@"3C · WebKit CSS" status:@"SKIP" detail:@"CSS fixture/controller unavailable"];[self finishTest];return;}
        NSUInteger token=self.generation;
        NSURL *dir=[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[@"td-selftest-" stringByAppendingString:NSUUID.UUID.UUIDString]] isDirectory:YES];
        self.fixtureDirectory=dir;
        BOOL ok=[NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:NO attributes:nil error:NULL];
        id original=[NSJSONSerialization JSONObjectWithData:files[@"manifest.json"] options:0 error:NULL];
        if(![original isKindOfClass:NSDictionary.class])ok=NO;
        NSMutableDictionary *manifest=ok?[original mutableCopy]:nil;
        manifest[@"description"]=@"TeleDrive local CSS self-test";
        NSData *manifestData=manifest?[NSJSONSerialization dataWithJSONObject:manifest options:0 error:NULL]:nil;
        if(ok)ok=manifestData&&[manifestData writeToURL:[dir URLByAppendingPathComponent:@"manifest.json"] options:NSDataWritingAtomic error:NULL]&&[files[@"test.css"] writeToURL:[dir URLByAppendingPathComponent:@"test.css"] options:NSDataWritingAtomic error:NULL];
        if(!ok){[self record:@"3C · WebKit CSS" status:@"FAIL" detail:@"Fixture write failed"];[self finishTest];return;}
        __weak typeof(self) weakSelf=self;
        [WKWebExtension extensionWithResourceBaseURL:dir completionHandler:^(WKWebExtension *extension,NSError *error){
            dispatch_async(dispatch_get_main_queue(),^{
                TDPackageSelfTest *o=weakSelf;if(!o.testing||o.generation!=token)return;
                if(error||!extension||extension.errors.count||extension.requestedPermissions.count){
                    NSMutableArray *messages=[NSMutableArray array];
                    if(error)[messages addObject:[NSString stringWithFormat:@"%@ (%@ %ld)",error.localizedDescription,error.domain,(long)error.code]];
                    for(NSError *issue in extension.errors)[messages addObject:[NSString stringWithFormat:@"%@ (%@ %ld)",issue.localizedDescription,issue.domain,(long)issue.code]];
                    if(extension.requestedPermissions.count)[messages addObject:[NSString stringWithFormat:@"Unexpected API permissions: %@",extension.requestedPermissions]];
                    [o record:@"3C · WebKit CSS" status:@"FAIL" detail:messages.count?[messages componentsJoinedByString:@"\n"]:@"WebKit returned no extension"];[o finishTest];return;
                }
                WKWebExtensionContext *context=[[WKWebExtensionContext alloc] initForExtension:extension];
                context.hasAccessToPrivateData=YES;
                for(WKWebExtensionMatchPattern *pattern in extension.allRequestedMatchPatterns)[context setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forMatchPattern:pattern];
                NSError *loadError=nil;
                if(![(WKWebExtensionController *)o.testController loadExtensionContext:context error:&loadError]){[o record:@"3C · WebKit CSS" status:@"FAIL" detail:loadError.localizedDescription?:@"Context load failed"];[o finishTest];return;}
                o.testContext=context;[o record:@"3C · WebKit CSS load" status:@"PASS" detail:[o tr:@"WebKit đã tải context thử nghiệm." en:@"WebKit loaded test extension context."]];
                o.phase=3;[o.probe loadHTMLString:@"<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\"><div id='td-probe'>fixture</div>" baseURL:[NSURL URLWithString:@"https://teledrive-selftest.invalid/"]];
            });
        }];
        return;
    }
#endif
    [self record:@"3C · WebKit CSS" status:@"SKIP" detail:@"Requires iOS / SDK 18.4+"];[self finishTest];
}
- (void)checkCSS:(NSUInteger)attempt generation:(NSUInteger)generation {
    if(!self.testing||self.generation!=generation)return;
    __weak typeof(self) weakSelf=self;
    [self.probe evaluateJavaScript:@"getComputedStyle(document.getElementById('td-probe')).color" completionHandler:^(id color,NSError *error){
        TDPackageSelfTest *o=weakSelf;if(!o.testing||o.generation!=generation)return;
        if(!error&&[color isEqual:@"rgb(12, 123, 45)"]){[o record:@"3D · CSS apply" status:@"PASS" detail:[o tr:@"CSS đã áp dụng lên trang thử." en:@"CSS applied to test page."]];[o finishTest];}
        else if(attempt<5)dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),^{[weakSelf checkCSS:attempt+1 generation:generation];});
        else{[o record:@"3D · CSS apply" status:error?@"FAIL":@"SKIP" detail:error.localizedDescription?:[o tr:@"Chưa xác nhận CSS trên HTML nội bộ; cần kiểm tra website HTTPS thật." en:@"CSS not confirmed on synthetic HTML; verify on a real HTTPS site."]];[o finishTest];}
    }];
}
@end

@interface TDPrivateBrowser : UIViewController <WKNavigationDelegate,UITextFieldDelegate,WKUIDelegate,UIDocumentPickerDelegate>
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) UITextField *address;
@property(nonatomic,weak) UIButton *cancelAddressButton;
@property(nonatomic,copy) NSString *addressBeforeEditing;
- (void)setAddressExpanded:(BOOL)expanded;
- (void)cancelAddressEditing;
@property(nonatomic,strong) UIScrollView *addressSuggestions;
@property(nonatomic,assign) BOOL addressShowingRecent;
- (void)hideAddressSuggestions;
- (void)updateAddressSuggestions;
- (void)addressChanged:(UITextField *)field;
- (void)navigateAddress:(NSURL *)url;
@property(nonatomic,strong) UILabel *status;
@property(nonatomic,strong) UIButton *toolsButton;
@property(nonatomic,strong) UIButton *recipeButton;
@property(nonatomic,strong) UIButton *settingsButton;
@property(nonatomic,strong) UIButton *syncButton;
@property(nonatomic,strong) TDTabSync *tabSync;
@property(nonatomic,strong) NSTimer *tabSyncControlTimer;
- (void)startTabSyncControlTimer;
- (void)showTabSync;
- (void)refreshTabSync:(TDBrowserList *)list;
- (void)pauseTabSync;
- (void)suspendTabSyncTimer;
- (void)refreshTabSyncButton;
- (BOOL)canSyncTabs;
- (void)syncPan:(UIPanGestureRecognizer *)pan;
- (void)mirrorTabAction:(TDTabSyncAction)action URL:(NSURL *)url;
@property(nonatomic,strong) UIButton *homeButton;
@property(nonatomic,copy) NSString *searchEngineID;
@property(nonatomic,strong) NSURL *homepageURL;
- (NSURL *)configuredHomeURL;
- (void)showHomepageFrom:(TDBrowserList *)list;
- (BOOL)saveHomepage:(NSURL *)url from:(TDBrowserList *)list;
- (void)goHome;
- (void)showSearchEnginesFrom:(TDBrowserList *)list;
@property(nonatomic,strong) NSURL *historyURL;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *historyEntries;
@property(nonatomic,assign) BOOL historyEnabled;
@property(nonatomic,assign) NSUInteger encryptedDNSMode;
@property(nonatomic,assign) BOOL encryptedDNSFailed;
- (BOOL)applyEncryptedDNS;
- (BOOL)encryptedDNSSupported;
- (NSString *)encryptedDNSLabel;
- (void)showEncryptedDNSFrom:(TDBrowserList *)list;
@property(nonatomic,assign) BOOL restoreTabsEnabled;
@property(nonatomic,assign) BOOL clearingBrowserData;
- (void)showRecipeEditor;
- (void)showBrowserSettings;
- (void)loadBrowserPreferences;
- (BOOL)saveBrowserPreferences;
- (void)recordVisit:(WKWebView *)web;
- (void)refreshBrowserSettings:(TDBrowserList *)list;
- (void)refreshHistory:(TDBrowserList *)history;
- (void)showDeleteHistoryFrom:(TDBrowserList *)history settings:(TDBrowserList *)settings;
- (void)showHistoryFrom:(TDBrowserList *)list;
- (void)showDeleteDataFrom:(TDBrowserList *)list;
- (void)clearWebsiteData:(BOOL)all from:(TDBrowserList *)list;
@property(nonatomic,weak) UIButton *reloadButton;
@property(nonatomic,weak) UIButton *backButton;
@property(nonatomic,weak) UIButton *forwardButton;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSURL *> *failedPageURLs;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSDictionary *> *pageFailures;
@property(nonatomic,strong) UIScrollView *pageErrorView;
@property(nonatomic,strong) UIView *cyberHome;
- (void)refreshCyberHome;
- (void)showCyberHomeSearch;
@property(nonatomic,weak) WKWebView *pageErrorTab;
@property(nonatomic,strong) NSDictionary *displayedPageFailure;
- (void)refreshPageError;
- (void)clearPageFailure:(WKWebView *)web;
- (void)recordPageFailure:(NSError *)error web:(WKWebView *)web retryURL:(NSURL *)retryURL;
- (void)retryFailedPage;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSURL *> *pendingGetURLs;
- (void)updateLanguage:(BOOL)vietnamese;
@property(nonatomic,strong) UIView *webContainer;
@property(nonatomic,strong) UIView *privacyCover;
@property(nonatomic,assign) BOOL foregroundInactive;
@property(nonatomic,weak) UIViewController *embeddedHost;
@property(nonatomic,weak) WKWebView *hostWeb;
@property(nonatomic,assign) BOOL regionVisible;
- (BOOL)setRegion:(CGRect)fraction;
- (void)hideRegion;
@property(nonatomic,weak) UIViewController *browserModal;
@property(nonatomic,strong) UIAlertController *pageDialog;
@property(nonatomic,copy) void (^pageDialogReply)(BOOL,NSString *);
- (void)cancelPageDialog;
- (void)resolvePageDialog:(BOOL)accepted dismiss:(BOOL)dismiss;
- (void)attachToHost:(UIViewController *)host;
- (void)applicationResigned:(NSNotification *)notification;
- (void)applicationBecameActive:(NSNotification *)notification;
- (void)presentBrowserModal:(UIViewController *)modal;
- (UIViewController *)activeBrowserModal;
@property(nonatomic,strong) UIButton *tabPicker;
@property(nonatomic,strong) UIView *tabOverview;
@property(nonatomic,strong) NSMapTable<WKWebView *,UIImage *> *tabPreviews;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSObject *> *previewRequests;
@property(nonatomic,strong) NSMapTable<WKWebView *,UIProgressView *> *cardProgress;
@property(nonatomic,strong) NSMapTable<WKWebView *,UILabel *> *cardPlaceholder;
@property(nonatomic,strong) UIProgressView *pageProgress;
@property(nonatomic,strong) NSTimer *pageProgressTimer;
- (void)startPageProgress;
- (void)stopPageProgress;
- (void)refreshPageProgress;
- (void)showTabOverview;
- (void)hideTabOverview;
- (void)rebuildTabOverview;
- (void)capturePreview:(WKWebView *)tab;
- (void)closeSpecificTab:(WKWebView *)tab;
- (WKWebView *)attachTabWithConfiguration:(WKWebViewConfiguration *)config;
@property(nonatomic,strong) UIButton *addTabButton;
@property(nonatomic,strong) NSMutableArray<WKWebView *> *tabs;
@property(nonatomic,strong) WKWebsiteDataStore *dataStore;
@property(nonatomic,strong) TDSecureBrowserProxy *secureProxy;
@property(nonatomic,assign) BOOL secureProxyStarting;
@property(nonatomic,assign) BOOL secureProxyEnabled;
@property(nonatomic,assign) NSUInteger secureProxyGeneration;
- (void)toggleSecureProxyFrom:(TDBrowserList *)list;
- (void)stopSecureProxy;
@property(nonatomic,strong) NSURL *tabSessionURL;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSURL *> *restorableURLs;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSURL *> *deferredURLs;
@property(nonatomic,weak) WKWebView *preloadingTab;
@property(nonatomic,strong) NSURL *preloadingURL;
@property(nonatomic,strong) NSHashTable<WKWebView *> *preloadAttempted;
@property(nonatomic,assign) BOOL preloadScheduled;
- (void)scheduleSavedHomePreload;
- (void)preloadSavedHomeTab;
- (void)cancelSavedHomePreload;
- (BOOL)canPreloadSavedHomeTab:(WKWebView *)tab;
@property(nonatomic,assign) BOOL restoringTabs;
- (void)restoreTabSession;
- (void)saveTabSession;
- (WKWebViewConfiguration *)newTabConfiguration;
@property(nonatomic,strong) WKProcessPool *processPool;
@property(nonatomic,strong) UIDocumentPickerViewController *importPicker;
@property(nonatomic,copy) NSString *importKind;
@property(nonatomic,copy) NSString *importOrigin;
@property(nonatomic,weak) WKWebView *fileImportTab;
@property(nonatomic,strong) NSURL *pendingImportURL;
@property(nonatomic,assign) BOOL pendingImportScope;
@property(nonatomic,assign) BOOL pendingImportReady;
@property(nonatomic,assign) BOOL fileReadInFlight;
@property(nonatomic,assign) NSUInteger fileReadGeneration;
@property(nonatomic,strong) NSFileCoordinator *fileReadCoordinator;
@property(nonatomic,weak) UIAlertController *fileReadProgress;
- (void)cancelFileImport;
- (void)completeFileImport;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *noticeQueue;
@property(nonatomic,assign) BOOL noticeScheduled;
@property(nonatomic,weak) UIAlertController *noticeAlert;
- (void)notice:(NSString *)message;
- (void)drainNotices;
- (void)scheduleNotices;
@property(nonatomic,strong) TDPackageDownload *packageDownload;
@property(nonatomic,weak) UIAlertController *packageProgress;
- (void)showURLImport:(NSString *)kind;
- (void)beginURLImport:(NSURL *)url kind:(NSString *)kind tab:(WKWebView *)tab epoch:(NSUInteger)epoch origin:(NSString *)origin;
- (void)cancelURLImport;
- (BOOL)canImportPackage:(NSString *)kind;
- (void)saveImportedScript:(NSData *)data name:(NSString *)name origin:(NSString *)origin;
- (void)importExtensionData:(NSData *)archive origin:(NSString *)origin;
@property(nonatomic,copy) NSString *accountScope;
@property(nonatomic,strong) NSURL *libraryURL;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *recipeLibrary;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSString *> *tabRecipes;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSDictionary *> *pausedRecipes;
- (NSDictionary *)recipeForID:(NSString *)identifier;
- (NSDictionary *)selectedRecipe;
- (void)refreshRecipeLibrary:(TDBrowserList *)list;
- (void)editRecipe:(NSDictionary *)record from:(TDBrowserList *)list;
- (void)editRecipe:(NSDictionary *)record from:(TDBrowserList *)list tabOnly:(BOOL)tabOnly;
- (void)editRecipeStep:(NSMutableArray *)steps index:(NSUInteger)index kind:(NSString *)kind list:(TDBrowserList *)list refresh:(void (^)(void))refresh;
- (void)showRecipeRecord:(NSDictionary *)record from:(TDBrowserList *)list;
- (void)resumeTabRecipe;
- (void)discardTabRecipe;
- (void)stopScriptExecution;
- (void)setScriptEnabled:(BOOL)enabled record:(NSDictionary *)record;
- (void)editImportedRecord:(NSDictionary *)record file:(NSString *)file;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *scriptLibrary;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *extensionLibrary;
@property(nonatomic,copy) NSString *activeExtensionID;
@property(nonatomic,copy) NSString *scriptID;
@property(nonatomic,strong) NSMutableDictionary<NSString *,NSArray *> *scriptLogs;
@property(nonatomic,assign) BOOL scriptInFlight;
@property(nonatomic,copy) NSString *executingScriptID;
@property(nonatomic,assign) BOOL executingScriptCooperative;
@property(nonatomic,assign) BOOL scriptPauseRequested;
@property(nonatomic,assign) BOOL scriptPauseChanging;
@property(nonatomic,assign) BOOL scriptCheckpointPaused;
@property(nonatomic,assign) BOOL scriptCheckpointPolling;
@property(nonatomic,assign) NSUInteger scriptPauseRevision;
@property(nonatomic,weak) TDBrowserList *scriptRunPanel;
- (void)showRunningScriptPanel:(NSDictionary *)record;
- (void)refreshRunningScriptPanel:(TDBrowserList *)list record:(NSDictionary *)record;
- (void)pollScriptCheckpoint;
- (void)setCooperativeScriptPaused:(BOOL)paused;
@property(nonatomic,weak) WKWebView *executingScriptWeb;
@property(nonatomic,strong) NSHashTable<WKWebView *> *suppressAutomaticOnce;
- (void)showExtensionManager;
- (void)showPackageImportChoices:(NSString *)kind;
- (void)showImportedFiles:(NSDictionary *)record;
@property(nonatomic,strong) NSMutableArray<NSString *> *autoScriptQueue;
@property(nonatomic,assign) NSUInteger autoScriptEpoch;
- (BOOL)scriptSupportsAutomaticRun:(NSDictionary *)record;
- (void)queueAutomaticScriptsForWeb:(WKWebView *)web;
- (void)runNextAutomaticScript;
- (void)executeScriptRecord:(NSDictionary *)record web:(WKWebView *)tab epoch:(NSUInteger)epoch automatic:(BOOL)automatic;
@property(nonatomic,assign) NSUInteger scriptRunToken;
@property(nonatomic,copy) NSString *scriptSource;
@property(nonatomic,copy) NSString *scriptName;
@property(nonatomic,copy) NSString *scriptOrigin;
@property(nonatomic,assign) NSUInteger documentEpoch;
@property(nonatomic,strong) id extensionController;
@property(nonatomic,strong) id extensionContext;
@property(nonatomic,strong) NSURL *extensionDirectory;
@property(nonatomic,copy) NSString *extensionName;
@property(nonatomic,assign) BOOL extensionLoading;
@property(nonatomic,weak) WKWebView *recipeWeb;
@property(nonatomic,strong) NSTimer *waitTimer;
@property(nonatomic,assign) NSTimeInterval waitDeadline;
@property(nonatomic,assign) NSTimeInterval waitRemaining;
@property(nonatomic,assign) BOOL waiting;
@property(nonatomic,assign) BOOL paused;
@property(nonatomic,copy) NSString *lastTaskStatus;
@property(nonatomic,strong) NSURL *initialURL;
@property(nonatomic,copy) NSArray<NSDictionary *> *steps;
@property(nonatomic,copy) NSString *approvedOrigin;
@property(nonatomic,assign) BOOL vi;
@property(nonatomic,assign) BOOL running;
@property(nonatomic,assign) NSUInteger generation;
@property(nonatomic,assign) NSUInteger stepIndex;
@property(nonatomic,assign) BOOL closed;
@property(nonatomic,strong) UIAlertController *pendingConfirmation;
- (BOOL)removeExtension;
- (void)showScriptTools;
- (void)showExtensionTools;
- (void)pickImport:(NSString *)kind;
- (void)pickImport:(NSString *)kind folder:(BOOL)folder;
- (void)confirmScript;
- (void)loadLibrary;
- (BOOL)saveLibrary;
- (void)showScriptRecord:(NSDictionary *)record;
- (void)showScriptCompatibility:(NSDictionary *)record;
- (void)checkScriptVersion:(NSDictionary *)record;
- (BOOL)canCheckScriptVersion:(NSDictionary *)record;
- (void)downloadScriptVersion:(NSDictionary *)record url:(NSURL *)url tab:(WKWebView *)tab epoch:(NSUInteger)epoch;
- (void)setScriptAutomatic:(BOOL)automatic record:(NSDictionary *)record;
- (void)showExtensionRecord:(NSDictionary *)record;
- (void)activateExtension:(NSDictionary *)record;
- (void)activateExtension:(NSDictionary *)record replacingActive:(BOOL)replace;
- (BOOL)offerManualContentPackage:(id)manifest readFile:(NSData *(^)(NSString *))readFile origin:(NSString *)origin match:(NSString *)match;
- (void)importCSSFolder:(NSURL *)folder origin:(NSString *)origin;
- (void)importExtensionArchive:(NSURL *)url origin:(NSString *)origin;
- (void)importExtensionManifest:(NSData *)manifestData readFile:(NSData *(^)(NSString *))readFile origin:(NSString *)origin;
@end
static TDPrivateBrowser *currentBrowser;
// Main-thread only: prevent reopening a profile while its asynchronous deletion is pending.
static NSMutableSet<NSString *> *TDClearingProfiles;
@implementation TDPrivateBrowser
- (NSString *)label:(NSString *)vi en:(NSString *)en {return self.vi?vi:en;}
- (UIButton *)button:(NSString *)label action:(SEL)action {
    UIButton *button=[UIButton buttonWithType:UIButtonTypeSystem];
    [button setTitle:label forState:UIControlStateNormal];
    button.titleLabel.font=[UIFont systemFontOfSize:14 weight:UIFontWeightSemibold];
    [button addTarget:self action:action forControlEvents:UIControlEventTouchUpInside];
    [button.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    return button;
}
// Browser toolbar: semantic adaptive colors, shared geometry and icon weights.
- (UIButton *)toolbarIcon:(NSString *)symbol fallback:(NSString *)fallback action:(SEL)action filled:(BOOL)filled {
    UIButton *button=[self button:@"" action:action];
    UIImageSymbolConfiguration *symbols=[UIImageSymbolConfiguration configurationWithPointSize:19 weight:UIImageSymbolWeightMedium scale:UIImageSymbolScaleMedium];
    UIImage *image=[UIImage systemImageNamed:symbol withConfiguration:symbols]?:[UIImage systemImageNamed:fallback withConfiguration:symbols];
    [button setImage:image forState:UIControlStateNormal];
    button.imageView.contentMode=UIViewContentModeScaleAspectFit;
    button.contentHorizontalAlignment=UIControlContentHorizontalAlignmentCenter;
    button.contentVerticalAlignment=UIControlContentVerticalAlignmentCenter;
    button.layer.cornerRadius=12;
    button.layer.cornerCurve=kCACornerCurveContinuous;
    button.clipsToBounds=YES;
    if(filled){button.backgroundColor=TDCyberPanel();TDCyberOutline(button,8);}
    [button setTitleColor:TDCyberInk() forState:UIControlStateNormal];
    NSLayoutConstraint *width=[button.widthAnchor constraintEqualToConstant:44];
    width.priority=999; width.active=YES;
    [button setContentHuggingPriority:UILayoutPriorityDefaultHigh forAxis:UILayoutConstraintAxisHorizontal];
    [button setContentCompressionResistancePriority:UILayoutPriorityDefaultHigh forAxis:UILayoutConstraintAxisHorizontal];
    return button;
}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor=TDCyberBase();
    self.view.clipsToBounds=YES;
    self.view.tintColor=TDCyberInk();
    [self loadLibrary];
    [self loadBrowserPreferences];
    self.scriptLogs=[NSMutableDictionary dictionary];
    self.tabSync=[TDTabSync new];
    self.tabRecipes=[NSMapTable weakToStrongObjectsMapTable];self.pausedRecipes=[NSMapTable weakToStrongObjectsMapTable];
    self.suppressAutomaticOnce=[NSHashTable weakObjectsHashTable];
    self.tabs=[NSMutableArray array];
    self.tabPreviews=[NSMapTable weakToStrongObjectsMapTable];self.previewRequests=[NSMapTable weakToStrongObjectsMapTable];
    self.cardProgress=[NSMapTable weakToStrongObjectsMapTable];self.cardPlaceholder=[NSMapTable weakToStrongObjectsMapTable];
    self.failedPageURLs=[NSMapTable weakToStrongObjectsMapTable];
    self.pageFailures=[NSMapTable weakToStrongObjectsMapTable];
    self.pendingGetURLs=[NSMapTable weakToStrongObjectsMapTable];
    self.restorableURLs=[NSMapTable weakToStrongObjectsMapTable];
    self.deferredURLs=[NSMapTable weakToStrongObjectsMapTable];
    self.preloadAttempted=[NSHashTable weakObjectsHashTable];
    // Account-specific persistent WebKit profile, never the Tauri/default store.
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*)){
        NSString *scope=self.accountScope;
        NSString *uuidText=[NSString stringWithFormat:@"%@-%@-%@-%@-%@",
            [scope substringWithRange:NSMakeRange(0,8)],[scope substringWithRange:NSMakeRange(8,4)],
            [scope substringWithRange:NSMakeRange(12,4)],[scope substringWithRange:NSMakeRange(16,4)],
            [scope substringWithRange:NSMakeRange(20,12)]];
        NSUUID *identifier=[[NSUUID alloc] initWithUUIDString:uuidText];
        if(identifier)self.dataStore=[WKWebsiteDataStore dataStoreForIdentifier:identifier];
    }
#endif
    // Older iOS cannot isolate multiple persistent profiles; do not share default cookies.
    if(!self.dataStore)self.dataStore=WKWebsiteDataStore.nonPersistentDataStore;
    [self applyEncryptedDNS];
    self.processPool=[WKProcessPool new];
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        WKWebExtensionControllerConfiguration *configuration=[WKWebExtensionControllerConfiguration nonPersistentConfiguration];
        configuration.defaultWebsiteDataStore=self.dataStore;
        self.extensionController=[[WKWebExtensionController alloc] initWithConfiguration:configuration];
    }
#endif
    self.webContainer=[UIView new];
    // A thin overlay at the exact bottom edge of the web content, not a status row.
    self.pageProgress=[[UIProgressView alloc] initWithProgressViewStyle:UIProgressViewStyleBar];
    self.pageProgress.progressTintColor=self.view.tintColor;self.pageProgress.trackTintColor=UIColor.separatorColor;
    self.pageProgress.translatesAutoresizingMaskIntoConstraints=NO;self.pageProgress.hidden=YES;self.pageProgress.userInteractionEnabled=NO;
    self.pageProgress.accessibilityLabel=[self label:@"Tiến trình tải trang" en:@"Page loading progress"];
    [self.webContainer addSubview:self.pageProgress];
    [NSLayoutConstraint activateConstraints:@[[self.pageProgress.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],[self.pageProgress.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor],[self.pageProgress.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor],[self.pageProgress.heightAnchor constraintEqualToConstant:2]]];
    self.tabPicker=[self button:@"" action:@selector(showTabOverview)];
    self.tabPicker.titleLabel.lineBreakMode=NSLineBreakByTruncatingTail;
    [self.tabPicker setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    self.addTabButton=[self button:@"+" action:@selector(addTab)];
    [self.addTabButton.widthAnchor constraintEqualToConstant:44].active=YES;
    [self.tabPicker setImage:[UIImage systemImageNamed:@"square.on.square"] forState:UIControlStateNormal];
    self.address=[UITextField new];self.address.borderStyle=UITextBorderStyleNone;
    self.address.font=[UIFont systemFontOfSize:15 weight:UIFontWeightMedium];
    self.address.textColor=TDCyberText();
    self.address.backgroundColor=UIColor.clearColor;
    self.address.textAlignment=NSTextAlignmentLeft;
    self.address.adjustsFontSizeToFitWidth=NO;
    self.address.translatesAutoresizingMaskIntoConstraints=NO;
    self.address.keyboardType=UIKeyboardTypeWebSearch;self.address.autocapitalizationType=UITextAutocapitalizationTypeNone;
    self.address.autocorrectionType=UITextAutocorrectionTypeNo;self.address.returnKeyType=UIReturnKeyGo;
    self.address.delegate=self;self.address.text=self.initialURL.absoluteString;
    [self.address addTarget:self action:@selector(addressChanged:) forControlEvents:UIControlEventEditingChanged];
    self.address.clearButtonMode=UITextFieldViewModeWhileEditing;
    [self.address.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    self.status=[UILabel new];self.status.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
    self.status.textColor=TDCyberMuted();self.status.numberOfLines=2;
    self.status.hidden=YES;self.status.text=nil;
    self.homeButton=[self toolbarIcon:@"house" fallback:@"house" action:@selector(goHome) filled:YES];
    self.toolsButton=[self toolbarIcon:@"puzzlepiece.extension" fallback:@"puzzlepiece" action:@selector(showTools) filled:YES];
    self.recipeButton=[self toolbarIcon:@"list.bullet.rectangle" fallback:@"list.bullet" action:@selector(showRecipeEditor) filled:YES];
    self.syncButton=[self button:@"" action:@selector(showTabSync)];
    [self.syncButton setImage:[UIImage systemImageNamed:@"rectangle.2.swap"]?:[UIImage systemImageNamed:@"square.on.square"] forState:UIControlStateNormal];
    self.syncButton.layer.cornerRadius=12;self.syncButton.clipsToBounds=YES;
    self.syncButton.accessibilityValue=[self label:@"Tắt" en:@"Off"];
    self.settingsButton=[self button:@"" action:@selector(showBrowserSettings)];
    [self.settingsButton setImage:[UIImage systemImageNamed:@"gearshape"] forState:UIControlStateNormal];
    UIButton *reloadButton=[self toolbarIcon:@"arrow.clockwise" fallback:@"arrow.clockwise" action:@selector(reload) filled:NO];
    self.reloadButton=reloadButton;

    // The address and reload action share one continuous 44pt pill.
    // A real stack, rather than a UITextField rightView with its own constraints,
    // preserves a predictable text width and centered reload hit target.
    // Keep the native clear (×) inside the editing field; reload stays separate.
    self.address.overrideUserInterfaceStyle=UIUserInterfaceStyleDark;
    self.address.tintColor=TDCyberInk();
    [self.address setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [self.address setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    UIStackView *addressSurface=[[UIStackView alloc] initWithArrangedSubviews:@[self.address,reloadButton]];
    addressSurface.axis=UILayoutConstraintAxisHorizontal;
    addressSurface.alignment=UIStackViewAlignmentFill;
    addressSurface.distribution=UIStackViewDistributionFill;
    addressSurface.spacing=0;
    addressSurface.layoutMarginsRelativeArrangement=YES;
    addressSurface.directionalLayoutMargins=NSDirectionalEdgeInsetsMake(0,12,0,0);
    addressSurface.insetsLayoutMarginsFromSafeArea=NO;
    addressSurface.layer.cornerRadius=12;
    addressSurface.layer.cornerCurve=kCACornerCurveContinuous;
    addressSurface.clipsToBounds=YES;
    addressSurface.backgroundColor=TDCyberPanel();TDCyberOutline(addressSurface,8);
    [addressSurface setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [addressSurface setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
    [addressSurface.heightAnchor constraintEqualToConstant:44].active=YES;
    [self.address.widthAnchor constraintGreaterThanOrEqualToConstant:0].active=YES;
    UIButton *cancelAddress=[self toolbarIcon:@"xmark" fallback:@"xmark" action:@selector(cancelAddressEditing) filled:YES];
    cancelAddress.hidden=YES;self.cancelAddressButton=cancelAddress;
    UIStackView *addressBar=[[UIStackView alloc] initWithArrangedSubviews:@[self.homeButton,addressSurface,self.toolsButton,self.recipeButton,cancelAddress]];
    addressBar.axis=UILayoutConstraintAxisHorizontal;
    addressBar.alignment=UIStackViewAlignmentCenter;
    addressBar.distribution=UIStackViewDistributionFill;
    addressBar.spacing=6;
    addressBar.layoutMarginsRelativeArrangement=YES;
    // Keep spacing around toolbar controls, not around the actual website.
    addressBar.directionalLayoutMargins=NSDirectionalEdgeInsetsMake(4,8,4,8);
    addressBar.insetsLayoutMarginsFromSafeArea=NO;
    for(UIButton *control in @[self.homeButton,self.toolsButton,self.recipeButton]){
        [control.heightAnchor constraintEqualToConstant:44].active=YES;
    }
    UIButton *backButton=[self button:@"" action:@selector(back)];
    [backButton setImage:[UIImage systemImageNamed:@"chevron.left"] forState:UIControlStateNormal];
    self.backButton=backButton;
    UIButton *forwardButton=[self button:@"" action:@selector(forward)];
    [forwardButton setImage:[UIImage systemImageNamed:@"chevron.right"] forState:UIControlStateNormal];
    self.forwardButton=forwardButton;
    UIStackView *navigation=[[UIStackView alloc] initWithArrangedSubviews:@[backButton,forwardButton,self.tabPicker,self.syncButton,self.settingsButton]];
    navigation.distribution=UIStackViewDistributionFillEqually;
    navigation.layoutMarginsRelativeArrangement=YES;
    navigation.insetsLayoutMarginsFromSafeArea=NO;
    navigation.directionalLayoutMargins=NSDirectionalEdgeInsetsMake(3,8,3,8);
    navigation.backgroundColor=TDCyberPanel();TDCyberOutline(navigation,10);
    UIStackView *stack=[[UIStackView alloc] initWithArrangedSubviews:@[addressBar,self.status,self.webContainer,navigation]];
    stack.axis=UILayoutConstraintAxisVertical;stack.alignment=UIStackViewAlignmentFill;stack.spacing=4;stack.translatesAutoresizingMaskIntoConstraints=NO;
    [self.view addSubview:stack];
    // React has already reserved the system safe area and main navigation.
    // Pin the native browser directly to its measured region, avoiding a second inset.
    self.view.insetsLayoutMarginsFromSafeArea=NO;self.view.preservesSuperviewLayoutMargins=NO;self.view.layoutMargins=UIEdgeInsetsZero;
    [NSLayoutConstraint activateConstraints:@[
        [stack.topAnchor constraintEqualToAnchor:self.view.topAnchor],
        [stack.bottomAnchor constraintEqualToAnchor:self.view.bottomAnchor],
        [stack.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],
        [stack.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor]
    ]];
    [self.webContainer setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisVertical];
    [self.webContainer setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisVertical];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(applicationResigned:) name:UIApplicationWillResignActiveNotification object:nil];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(applicationBecameActive:) name:UIApplicationDidBecomeActiveNotification object:nil];
    [self updateLanguage:self.vi];
    [self restoreTabSession];
}
- (void)attachToHost:(UIViewController *)host {
    self.embeddedHost=host;self.hostWeb=TDHostWeb(host.view);
    [host addChildViewController:self];
    self.view.translatesAutoresizingMaskIntoConstraints=YES;
    self.view.autoresizingMask=UIViewAutoresizingNone;
    self.view.hidden=YES;self.view.frame=CGRectZero;
    [host.view addSubview:self.view];
    [self didMoveToParentViewController:host];
}
- (BOOL)setRegion:(CGRect)fraction {
    UIViewController *host=self.embeddedHost;WKWebView *source=self.hostWeb;
    if(self.closed||!host||!source||!source.window||self.foregroundInactive)return NO;
    CGRect bounds=source.bounds;
    CGRect relative=CGRectMake(bounds.origin.x+fraction.origin.x*bounds.size.width,
        bounds.origin.y+fraction.origin.y*bounds.size.height,
        fraction.size.width*bounds.size.width,fraction.size.height*bounds.size.height);
    CGRect frame=CGRectIntersection([source convertRect:relative toView:host.view],host.view.bounds);
    if(CGRectIsNull(frame)||frame.size.width<100||frame.size.height<100){[self hideRegion];return NO;}
    self.view.frame=frame;self.regionVisible=YES;self.view.hidden=NO;
    [self startPageProgress];[self refreshPageProgress];
    [self startTabSyncControlTimer];[self refreshTabSyncButton];
    [self scheduleSavedHomePreload];
    return YES;
}
- (void)hideRegion {
    if(self.closed)return;
    if(self.regionVisible){
        [self cancelURLImport];
        [self cancelSavedHomePreload];
        [self suspendTabSyncTimer];
        [self hideAddressSuggestions];
        [self saveTabSession];
        [self.pausedRecipes removeAllObjects];
        [self cancelPageDialog];
        self.documentEpoch++;
        if(self.running||self.paused)[self stopRecipe];
        [self.view endEditing:YES];
        UIViewController *modal=[self activeBrowserModal];
        if(modal)[modal dismissViewControllerAnimated:NO completion:nil];
        self.browserModal=nil;
        [self cancelFileImport];
    }
    self.regionVisible=NO;self.view.hidden=YES;[self stopPageProgress];
    [self.privacyCover removeFromSuperview];self.privacyCover=nil;
}
- (UIViewController *)activeBrowserModal {
    UIViewController *modal=self.browserModal;
    return (modal.presentingViewController||modal.isBeingPresented)?modal:nil;
}
- (void)presentBrowserModal:(UIViewController *)modal {
    if(self.closed||!self.regionVisible||self.foregroundInactive||!self.embeddedHost||self.embeddedHost.presentedViewController)return;
    [self cancelSavedHomePreload];
    [self.address resignFirstResponder];[self hideAddressSuggestions];
    [self.tabSync invalidateControlCapture];
    if(![modal isKindOfClass:UIAlertController.class]&&![modal isKindOfClass:UIDocumentPickerViewController.class]){
        modal.overrideUserInterfaceStyle=UIUserInterfaceStyleDark;modal.view.tintColor=TDCyberInk();
        if([modal isKindOfClass:UINavigationController.class]){
            UINavigationBarAppearance *appearance=[UINavigationBarAppearance new];[appearance configureWithOpaqueBackground];
            appearance.backgroundColor=TDCyberBase();appearance.titleTextAttributes=@{NSForegroundColorAttributeName:TDCyberInk()};
            appearance.shadowColor=[TDCyberInk() colorWithAlphaComponent:0.25];
            UINavigationBar *bar=((UINavigationController *)modal).navigationBar;bar.standardAppearance=appearance;bar.scrollEdgeAppearance=appearance;bar.compactAppearance=appearance;
        }
        modal.modalPresentationStyle=UIModalPresentationCustom;
        modal.transitioningDelegate=[TDCenteredTransition shared];
    }
    self.browserModal=modal;
    [self.embeddedHost presentViewController:modal animated:YES completion:nil];
}
// FIX: Refresh native labels without reopening existing tabs.
- (void)updateLanguage:(BOOL)vietnamese {
    self.vi=vietnamese;
    self.address.attributedPlaceholder=[[NSAttributedString alloc] initWithString:[self label:@"Tìm kiếm hoặc nhập địa chỉ" en:@"Search or enter address"] attributes:@{NSForegroundColorAttributeName:TDCyberMuted()}];
    self.homeButton.accessibilityLabel=[self label:@"Trang chủ" en:@"Home"];
    self.toolsButton.accessibilityLabel=[self label:@"Tiện ích mở rộng" en:@"Extensions and tools"];
    self.recipeButton.accessibilityLabel=[self label:@"Kịch bản" en:@"Recipe"];

    self.syncButton.accessibilityLabel=[self label:@"Đồng bộ tab" en:@"Tab synchronization"];
    self.settingsButton.accessibilityLabel=[self label:@"Cài đặt trình duyệt" en:@"Browser settings"];
    self.reloadButton.accessibilityLabel=[self label:@"Tải lại" en:@"Reload"];
    self.cancelAddressButton.accessibilityLabel=[self label:@"Hủy nhập địa chỉ" en:@"Cancel address editing"];
    self.backButton.accessibilityLabel=[self label:@"Quay lại" en:@"Back"];
    self.forwardButton.accessibilityLabel=[self label:@"Tiến tới" en:@"Forward"];
    self.addTabButton.accessibilityLabel=[self label:@"Tab mới" en:@"New tab"];
    [self.cyberHome removeFromSuperview];self.cyberHome=nil;[self refreshCyberHome];
    self.displayedPageFailure=nil;[self refreshPageError];
    [self refreshTabs];[self refreshTabSyncButton];
}
- (void)refreshTabs {
    [self.tabPicker setTitle:[NSString stringWithFormat:@" %lu",(unsigned long)self.tabs.count] forState:UIControlStateNormal];
    self.tabPicker.accessibilityLabel=[NSString stringWithFormat:@"%@, %lu",[self label:@"Quản lý tab" en:@"Manage tabs"],(unsigned long)self.tabs.count];
    self.addTabButton.enabled=self.tabs.count<TDMaxTabs;
    if(self.tabOverview)[self rebuildTabOverview];
}
- (void)startPageProgress {
    if(self.pageProgressTimer||self.closed||!self.regionVisible||self.foregroundInactive)return;
    __weak typeof(self) weakSelf=self;
    self.pageProgressTimer=[NSTimer timerWithTimeInterval:0.15 repeats:YES block:^(NSTimer *timer){
        TDPrivateBrowser *o=weakSelf;if(!o||o.closed||!o.regionVisible||o.foregroundInactive){[timer invalidate];return;}
        [o refreshPageProgress];
    }];
    [[NSRunLoop mainRunLoop] addTimer:self.pageProgressTimer forMode:NSRunLoopCommonModes];
}
- (void)stopPageProgress {
    [self.pageProgressTimer invalidate];self.pageProgressTimer=nil;self.pageProgress.hidden=YES;self.pageProgress.progress=0;
}
- (void)refreshPageProgress {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData){self.pageProgress.hidden=YES;return;}
    WKWebView *active=self.web;
    BOOL loading=active&&active.loading;
    self.pageProgress.hidden=!loading;
    self.pageProgress.progress=loading?(float)MAX(0.0,MIN(1.0,active.estimatedProgress)):0;
    if(loading)[self.webContainer bringSubviewToFront:self.pageProgress];
    if(self.tabOverview)for(WKWebView *tab in self.tabs){
        UIProgressView *bar=[self.cardProgress objectForKey:tab];
        bar.hidden=!tab.loading;bar.progress=tab.loading?(float)MAX(0.0,MIN(1.0,tab.estimatedProgress)):0;
        UILabel *placeholder=[self.cardPlaceholder objectForKey:tab];
        if(placeholder)placeholder.text=tab.loading?[self label:@"Đang tải…" en:@"Loading…"]:
          [self.deferredURLs objectForKey:tab]?[self label:@"Chưa mở" en:@"Not opened"]:
          [self.pageFailures objectForKey:tab]?[self label:@"Không tải được trang" en:@"Page load failed"]:
          [self label:@"Chưa có ảnh xem trước" en:@"No preview yet"];
    }
}
- (void)capturePreview:(WKWebView *)tab {
    if(self.closed||self.foregroundInactive||!self.regionVisible||!tab||tab.hidden||tab.loading||!tab.URL||[self.pageFailures objectForKey:tab]||CGRectIsEmpty(tab.bounds))return;
    NSURL *url=tab.URL;NSObject *request=[NSObject new];[self.previewRequests setObject:request forKey:tab];
    WKSnapshotConfiguration *config=[WKSnapshotConfiguration new];config.snapshotWidth=@240;
    __weak typeof(self) weakSelf=self;
    [tab takeSnapshotWithConfiguration:config completionHandler:^(UIImage *image,NSError *error){
        TDPrivateBrowser *owner=weakSelf;
        if(!owner||owner.closed||owner.foregroundInactive||error||!image||
           ![owner.tabs containsObject:tab]||tab.loading||![tab.URL isEqual:url]||[owner.previewRequests objectForKey:tab]!=request)return;
        [owner.tabPreviews setObject:image forKey:tab];
        if(owner.tabOverview)[owner rebuildTabOverview];
    }];
}
- (void)hideTabOverview {
    [self.tabOverview removeFromSuperview];self.tabOverview=nil;[self.cardProgress removeAllObjects];[self.cardPlaceholder removeAllObjects];[self refreshCyberHome];[self refreshPageError];[self refreshPageProgress];
}
- (void)showTabOverview {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData)return;
    if(self.tabOverview){[self cancelSavedHomePreload];[self hideTabOverview];return;}
    [self.tabSync invalidateControlCapture];
    [self.address resignFirstResponder];
    [self capturePreview:self.web];
    self.tabOverview=[UIView new];self.tabOverview.backgroundColor=TDCyberBase();
    self.tabOverview.translatesAutoresizingMaskIntoConstraints=NO;
    [self.webContainer addSubview:self.tabOverview];
    [NSLayoutConstraint activateConstraints:@[
        [self.tabOverview.topAnchor constraintEqualToAnchor:self.webContainer.topAnchor],
        [self.tabOverview.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor],
        [self.tabOverview.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],
        [self.tabOverview.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor]
    ]];
    [self rebuildTabOverview];
}
- (void)rebuildTabOverview {
    if(!self.tabOverview)return;
    [self.cardProgress removeAllObjects];[self.cardPlaceholder removeAllObjects];
    // FIX: A snapshot arriving while the overview is open must not scroll the grid back to the top.
    CGFloat previousOffset=0;
    for(UIView *view in [self.tabOverview.subviews copy]){
        if([view isKindOfClass:UIScrollView.class])previousOffset=((UIScrollView *)view).contentOffset.y;
        [view removeFromSuperview];
    }
    UIScrollView *scroll=[UIScrollView new];scroll.translatesAutoresizingMaskIntoConstraints=NO;
    UIStackView *grid=[UIStackView new];grid.axis=UILayoutConstraintAxisVertical;grid.spacing=10;grid.translatesAutoresizingMaskIntoConstraints=NO;
    [self.tabOverview addSubview:scroll];[scroll addSubview:grid];
    [NSLayoutConstraint activateConstraints:@[
        [scroll.topAnchor constraintEqualToAnchor:self.tabOverview.topAnchor],
        [scroll.bottomAnchor constraintEqualToAnchor:self.tabOverview.bottomAnchor],
        [scroll.leadingAnchor constraintEqualToAnchor:self.tabOverview.leadingAnchor],
        [scroll.trailingAnchor constraintEqualToAnchor:self.tabOverview.trailingAnchor],
        [grid.topAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.topAnchor constant:8],
        [grid.bottomAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.bottomAnchor constant:-8],
        [grid.leadingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.leadingAnchor constant:8],
        [grid.trailingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.trailingAnchor constant:-8],
        [grid.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor constant:-16]
    ]];
    // Add and close tabs inside the overview, not on the main URL row.
    UILabel *heading=[UILabel new];
    heading.text=[self label:@"Quản lý tab" en:@"Manage tabs"];
    heading.font=[UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    UIButton *done=[self button:[self label:@"Xong" en:@"Done"] action:@selector(hideTabOverview)];
    [done.widthAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    UIStackView *overviewHeader=[[UIStackView alloc] initWithArrangedSubviews:@[heading,self.addTabButton,done]];
    overviewHeader.alignment=UIStackViewAlignmentCenter;overviewHeader.spacing=4;
    [grid addArrangedSubview:overviewHeader];

    __weak typeof(self) weakSelf=self;
    for(NSUInteger i=0;i<self.tabs.count;i+=2){
        UIStackView *row=[UIStackView new];row.spacing=10;row.distribution=UIStackViewDistributionFillEqually;
        for(NSUInteger j=i;j<MIN(i+2,self.tabs.count);j++){
            WKWebView *tab=self.tabs[j];
            UIStackView *card=[UIStackView new];card.axis=UILayoutConstraintAxisVertical;card.spacing=4;
            card.backgroundColor=TDCyberPanel();TDCyberOutline(card,10);card.clipsToBounds=YES;
            UIView *preview=[[UIView alloc] initWithFrame:CGRectZero];
            preview.backgroundColor=TDCyberBase();preview.clipsToBounds=YES;
            [preview.heightAnchor constraintEqualToAnchor:preview.widthAnchor multiplier:1.15].active=YES;
            UIImage *image=[self.tabPreviews objectForKey:tab];
            if(image){
                UIImageView *thumb=[[UIImageView alloc] initWithImage:image];thumb.contentMode=UIViewContentModeScaleAspectFill;thumb.clipsToBounds=YES;
                thumb.translatesAutoresizingMaskIntoConstraints=NO;[preview addSubview:thumb];
                [NSLayoutConstraint activateConstraints:@[[thumb.leadingAnchor constraintEqualToAnchor:preview.leadingAnchor],[thumb.trailingAnchor constraintEqualToAnchor:preview.trailingAnchor],[thumb.topAnchor constraintEqualToAnchor:preview.topAnchor],[thumb.bottomAnchor constraintEqualToAnchor:preview.bottomAnchor]]];
            }else{
                UILabel *placeholder=[UILabel new];placeholder.font=[UIFont preferredFontForTextStyle:UIFontTextStyleCaption1];placeholder.textColor=TDCyberMuted();placeholder.textAlignment=NSTextAlignmentCenter;placeholder.numberOfLines=2;
                placeholder.translatesAutoresizingMaskIntoConstraints=NO;[preview addSubview:placeholder];
                [NSLayoutConstraint activateConstraints:@[[placeholder.centerYAnchor constraintEqualToAnchor:preview.centerYAnchor],[placeholder.leadingAnchor constraintEqualToAnchor:preview.leadingAnchor constant:8],[placeholder.trailingAnchor constraintEqualToAnchor:preview.trailingAnchor constant:-8]]];
                [self.cardPlaceholder setObject:placeholder forKey:tab];
            }
            UIButton *open=[UIButton buttonWithType:UIButtonTypeSystem];open.translatesAutoresizingMaskIntoConstraints=NO;
            open.accessibilityLabel=tab.title?:tab.URL.host?:[self.deferredURLs objectForKey:tab].host?:[self label:@"Tab mới" en:@"New tab"];
            [open addAction:[UIAction actionWithHandler:^(UIAction *action){
                TDPrivateBrowser *owner=weakSelf;if([owner.tabs containsObject:tab])[owner showTab:tab];
            }] forControlEvents:UIControlEventTouchUpInside];
            [preview addSubview:open];
            [NSLayoutConstraint activateConstraints:@[[open.leadingAnchor constraintEqualToAnchor:preview.leadingAnchor],[open.trailingAnchor constraintEqualToAnchor:preview.trailingAnchor],[open.topAnchor constraintEqualToAnchor:preview.topAnchor],[open.bottomAnchor constraintEqualToAnchor:preview.bottomAnchor]]];
            UIProgressView *bar=[[UIProgressView alloc] initWithProgressViewStyle:UIProgressViewStyleBar];bar.progressTintColor=self.view.tintColor;bar.trackTintColor=UIColor.separatorColor;bar.userInteractionEnabled=NO;bar.translatesAutoresizingMaskIntoConstraints=NO;bar.hidden=YES;
            [preview addSubview:bar];[NSLayoutConstraint activateConstraints:@[[bar.leadingAnchor constraintEqualToAnchor:preview.leadingAnchor],[bar.trailingAnchor constraintEqualToAnchor:preview.trailingAnchor],[bar.bottomAnchor constraintEqualToAnchor:preview.bottomAnchor],[bar.heightAnchor constraintEqualToConstant:2]]];
            [self.cardProgress setObject:bar forKey:tab];
            UILabel *label=[UILabel new];label.text=tab.title.length?tab.title:(tab.URL.host?:[self.deferredURLs objectForKey:tab].host?:[self label:@"Tab mới" en:@"New tab"]);
            label.font=[UIFont preferredFontForTextStyle:UIFontTextStyleCaption1];label.textColor=TDCyberText();label.lineBreakMode=NSLineBreakByTruncatingTail;
            [label setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisHorizontal];
            UIButton *close=[UIButton buttonWithType:UIButtonTypeSystem];[close setImage:[UIImage systemImageNamed:@"xmark"] forState:UIControlStateNormal];
            close.accessibilityLabel=[self label:@"Đóng tab" en:@"Close tab"];close.enabled=self.tabs.count>1;
            [close.widthAnchor constraintEqualToConstant:44].active=YES;[close.heightAnchor constraintEqualToConstant:44].active=YES;
            [close addAction:[UIAction actionWithHandler:^(UIAction *action){[weakSelf closeSpecificTab:tab];}] forControlEvents:UIControlEventTouchUpInside];
            UIStackView *footer=[[UIStackView alloc] initWithArrangedSubviews:@[label,close]];
            footer.alignment=UIStackViewAlignmentCenter;footer.layoutMargins=UIEdgeInsetsMake(0,8,0,0);footer.layoutMarginsRelativeArrangement=YES;
            [card addArrangedSubview:footer];[card addArrangedSubview:preview];
            if(tab==self.web){card.layer.borderWidth=2;card.layer.borderColor=self.view.tintColor.CGColor;}
            [row addArrangedSubview:card];
        }
        if(row.arrangedSubviews.count==1)[row addArrangedSubview:[UIView new]];
        [grid addArrangedSubview:row];
    }
    [self.tabOverview layoutIfNeeded];
    CGFloat maximumOffset=MAX(0,scroll.contentSize.height-scroll.bounds.size.height);
    scroll.contentOffset=CGPointMake(0,MIN(MAX(0,previousOffset),maximumOffset));
    [self refreshPageProgress];
}
- (void)refreshStatus {
    [self refreshCyberHome];[self refreshPageError];[self refreshTabSyncButton];
    // The strip is exclusively for live recipe progress, never notices or errors.
    BOOL progress=(self.running||self.paused)&&(!self.web||![self.pageFailures objectForKey:self.web]);
    self.status.hidden=!progress;
    self.status.text=progress?(self.lastTaskStatus?:[self label:@"Đang chạy" en:@"Running"]):nil;
}
- (void)showCyberHomeSearch {
    if(self.cyberHome&&self.web&&!self.web.loading&&self.regionVisible){[self.address becomeFirstResponder];}
}
- (void)refreshCyberHome {
    WKWebView *tab=self.web;
    BOOL blank=tab&&!tab.URL&&!tab.loading&&![self.pendingGetURLs objectForKey:tab]&&![self.deferredURLs objectForKey:tab]&&![self.pageFailures objectForKey:tab]&&!self.closed&&!self.clearingBrowserData;
    if(!blank){[self.cyberHome removeFromSuperview];self.cyberHome=nil;return;}
    if(self.cyberHome){if(!self.tabOverview&&!self.addressSuggestions)[self.webContainer bringSubviewToFront:self.cyberHome];return;}
    TDCyberBackdrop *surface=[TDCyberBackdrop new];surface.translatesAutoresizingMaskIntoConstraints=NO;surface.backgroundColor=TDCyberBase();surface.contentMode=UIViewContentModeRedraw;
    self.cyberHome=surface;[self.webContainer addSubview:surface];
    [NSLayoutConstraint activateConstraints:@[[surface.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],[surface.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor],[surface.topAnchor constraintEqualToAnchor:self.webContainer.topAnchor],[surface.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor]]];
    UIScrollView *scroll=[UIScrollView new];scroll.translatesAutoresizingMaskIntoConstraints=NO;scroll.contentInsetAdjustmentBehavior=UIScrollViewContentInsetAdjustmentNever;[surface addSubview:scroll];
    [NSLayoutConstraint activateConstraints:@[[scroll.leadingAnchor constraintEqualToAnchor:surface.leadingAnchor],[scroll.trailingAnchor constraintEqualToAnchor:surface.trailingAnchor],[scroll.topAnchor constraintEqualToAnchor:surface.topAnchor],[scroll.bottomAnchor constraintEqualToAnchor:surface.bottomAnchor]]];
    UIStackView *stack=[UIStackView new];stack.axis=UILayoutConstraintAxisVertical;stack.spacing=14;stack.translatesAutoresizingMaskIntoConstraints=NO;[scroll addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[[stack.leadingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.leadingAnchor constant:20],[stack.trailingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.trailingAnchor constant:-20],[stack.topAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.topAnchor constant:28],[stack.bottomAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.bottomAnchor constant:-24],[stack.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor constant:-40]]];
    UILabel *(^label)(NSString *,CGFloat,UIColor *,UIFontWeight)=^UILabel *(NSString *title,CGFloat size,UIColor *color,UIFontWeight weight){
        UILabel *l=[UILabel new];l.text=title;l.font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:size weight:weight]];l.adjustsFontForContentSizeCategory=YES;l.textColor=color;l.numberOfLines=0;return l;
    };
    UILabel *mark=label(@"TELEDRIVE  ///",22,TDCyberInk(),UIFontWeightHeavy);
    UILabel *hero=label(@"BROWSER",42,TDCyberInk(),UIFontWeightBlack);hero.font=[UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:42 weight:UIFontWeightBlack]];hero.accessibilityTraits|=UIAccessibilityTraitHeader;
    UIStackView *branding=[[UIStackView alloc] initWithArrangedSubviews:@[mark,hero]];branding.axis=UILayoutConstraintAxisVertical;branding.spacing=0;
    UIImageView *globe=[[UIImageView alloc] initWithImage:[UIImage systemImageNamed:@"globe" withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:54 weight:UIImageSymbolWeightUltraLight]]];
    globe.tintColor=TDCyberInk();globe.contentMode=UIViewContentModeScaleAspectFit;globe.isAccessibilityElement=NO;[globe.widthAnchor constraintEqualToConstant:64].active=YES;
    UIStackView *heroRow=[[UIStackView alloc] initWithArrangedSubviews:@[branding,globe]];heroRow.spacing=8;heroRow.alignment=UIStackViewAlignmentCenter;[stack addArrangedSubview:heroRow];
    [stack addArrangedSubview:label([self label:@"Tìm kiếm và truy cập web" en:@"Search and browse the web"],15,TDCyberMuted(),UIFontWeightMedium)];
    UIButton *(^actionButton)(NSString *,NSString *,SEL)=^UIButton *(NSString *title,NSString *symbol,SEL action){
        UIButton *b=[self button:title action:action];b.backgroundColor=TDCyberPanel();TDCyberOutline(b,8);
        [b setTitleColor:TDCyberInk() forState:UIControlStateNormal];[b setImage:[UIImage systemImageNamed:symbol] forState:UIControlStateNormal];
        b.titleLabel.numberOfLines=0;b.titleLabel.textAlignment=NSTextAlignmentCenter;b.contentEdgeInsets=UIEdgeInsetsMake(8,4,8,4);return b;
    };
    [stack addArrangedSubview:actionButton([self label:@"Tìm kiếm trên web" en:@"Search the web"],@"magnifyingglass",@selector(showCyberHomeSearch))];
    [stack addArrangedSubview:label([self label:@"TRUY CẬP NHANH" en:@"QUICK ACCESS"],13,TDCyberInk(),UIFontWeightBold)];
    UIStackView *actions=[[UIStackView alloc] initWithArrangedSubviews:@[actionButton([self label:@"Trang chủ" en:@"Homepage"],@"house",@selector(goHome)),actionButton([self label:@"Quản lý tab" en:@"Tabs"],@"square.on.square",@selector(showTabOverview)),actionButton([self label:@"Cài đặt" en:@"Settings"],@"gearshape",@selector(showBrowserSettings))]];
    actions.axis=UIAccessibilityIsBoldTextEnabled()||UIContentSizeCategoryIsAccessibilityCategory(self.traitCollection.preferredContentSizeCategory)?UILayoutConstraintAxisVertical:UILayoutConstraintAxisHorizontal;actions.distribution=UIStackViewDistributionFillEqually;actions.spacing=6;[stack addArrangedSubview:actions];
    [stack addArrangedSubview:label([self label:@"TRUY CẬP GẦN ĐÂY" en:@"RECENTLY VISITED"],13,TDCyberInk(),UIFontWeightBold)];
    NSArray *recent=self.historyEnabled?[self addressMatches:@""]:@[];
    if(!recent.count)[stack addArrangedSubview:label([self label:@"Chưa có lịch sử truy cập" en:@"No browsing history"],14,TDCyberMuted(),UIFontWeightRegular)];
    __weak typeof(self) weakSelf=self;
    for(NSUInteger i=0;i<MIN((NSUInteger)4,recent.count);i++){
        NSDictionary *entry=recent[i];NSURL *url=TDHTTPS(entry[@"url"]);if(!url)continue;
        UIButtonConfiguration *config=[UIButtonConfiguration plainButtonConfiguration];config.title=[entry[@"title"] length]?entry[@"title"]:url.host;config.subtitle=url.host;config.image=[UIImage systemImageNamed:@"globe"];config.imagePadding=10;config.titlePadding=4;config.baseForegroundColor=TDCyberText();config.contentInsets=NSDirectionalEdgeInsetsMake(10,12,10,12);
        UIButton *b=[UIButton buttonWithConfiguration:config primaryAction:[UIAction actionWithHandler:^(UIAction *a){(void)a;[weakSelf navigateAddress:url];}]];
        b.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;b.backgroundColor=TDCyberPanel();TDCyberOutline(b,8);[b.heightAnchor constraintGreaterThanOrEqualToConstant:52].active=YES;[stack addArrangedSubview:b];
    }
    if(self.tabOverview)[self.webContainer bringSubviewToFront:self.tabOverview];
    if(self.addressSuggestions)[self.webContainer bringSubviewToFront:self.addressSuggestions];
}
// Native error surface: never inject error HTML into the website's document or history.
- (void)refreshPageError {
    NSDictionary *failure=self.web?[self.pageFailures objectForKey:self.web]:nil;
    if(self.closed||self.clearingBrowserData)failure=nil;
    if(!failure){
        [self.pageErrorView removeFromSuperview];self.pageErrorView=nil;self.pageErrorTab=nil;self.displayedPageFailure=nil;
        if(self.web)self.web.accessibilityElementsHidden=NO;
        return;
    }
    if(self.pageErrorView&&self.pageErrorTab==self.web&&self.displayedPageFailure==failure){
        self.pageErrorView.hidden=self.tabOverview!=nil;
        if(!self.tabOverview&&!self.addressSuggestions)[self.webContainer bringSubviewToFront:self.pageErrorView];
        return;
    }
    [self.pageErrorView removeFromSuperview];
    self.pageErrorTab=self.web;self.displayedPageFailure=failure;
    self.web.accessibilityElementsHidden=YES;
    UIScrollView *scroll=[UIScrollView new];scroll.translatesAutoresizingMaskIntoConstraints=NO;
    scroll.backgroundColor=TDCyberBase();scroll.alwaysBounceVertical=NO;
    scroll.contentInsetAdjustmentBehavior=UIScrollViewContentInsetAdjustmentNever;
    scroll.accessibilityViewIsModal=YES;
    self.pageErrorView=scroll;
    [self.webContainer addSubview:scroll];
    [NSLayoutConstraint activateConstraints:@[
        [scroll.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],
        [scroll.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor],
        [scroll.topAnchor constraintEqualToAnchor:self.webContainer.topAnchor],
        [scroll.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor]
    ]];
    UIView *content=[UIView new];content.translatesAutoresizingMaskIntoConstraints=NO;[scroll addSubview:content];
    [NSLayoutConstraint activateConstraints:@[
        [content.topAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.topAnchor],
        [content.bottomAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.bottomAnchor],
        [content.leadingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.leadingAnchor],
        [content.trailingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.trailingAnchor],
        [content.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor]
    ]];
    NSInteger code=[failure[@"code"] integerValue];BOOL network=[failure[@"domain"] isEqual:NSURLErrorDomain];
    NSString *heading=[self label:@"Không thể truy cập trang web" en:@"This site can’t be reached"];
    NSString *reason=[self label:@"Không thể kết nối đến máy chủ." en:@"Could not connect to the server."];
    NSString *symbol=@"doc.text.magnifyingglass";
    if(network)switch(code){
        case NSURLErrorNotConnectedToInternet:
            heading=[self label:@"Không có kết nối Internet" en:@"No internet connection"];reason=[self label:@"Kiểm tra Wi-Fi hoặc dữ liệu di động." en:@"Check Wi-Fi or mobile data."];symbol=@"wifi.slash";break;
        case NSURLErrorCannotFindHost:case NSURLErrorDNSLookupFailed:
            reason=[self label:@"Không tìm thấy địa chỉ máy chủ (DNS)." en:@"The server address could not be found (DNS)."];break;
        case NSURLErrorTimedOut:
            reason=[self label:@"Máy chủ phản hồi quá lâu." en:@"The server took too long to respond."];break;
        case NSURLErrorNetworkConnectionLost:
            reason=[self label:@"Kết nối mạng bị gián đoạn." en:@"The network connection was interrupted."];break;
        case NSURLErrorSecureConnectionFailed:case NSURLErrorServerCertificateHasBadDate:case NSURLErrorServerCertificateUntrusted:case NSURLErrorServerCertificateHasUnknownRoot:case NSURLErrorServerCertificateNotYetValid:
            heading=[self label:@"Kết nối không an toàn" en:@"Connection is not secure"];reason=[self label:@"Không thể xác minh kết nối bảo mật với máy chủ." en:@"The secure connection to the server could not be verified."];symbol=@"lock.shield";break;
        default:break;
    }
    else if([failure[@"domain"] isEqual:WKErrorDomain]&&code==WKErrorWebContentProcessTerminated){
        heading=[self label:@"Trang web đã dừng" en:@"Page stopped"];reason=[self label:@"Tiến trình hiển thị trang đã kết thúc." en:@"The web content process terminated."];
    }
    UIImageView *icon=[[UIImageView alloc] initWithImage:[UIImage systemImageNamed:symbol withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:38 weight:UIImageSymbolWeightRegular]]];
    icon.tintColor=TDCyberInk();icon.contentMode=UIViewContentModeScaleAspectFit;
    icon.isAccessibilityElement=NO;
    UIView *iconRow=[UIView new];icon.translatesAutoresizingMaskIntoConstraints=NO;[iconRow addSubview:icon];
    [NSLayoutConstraint activateConstraints:@[[icon.leadingAnchor constraintEqualToAnchor:iconRow.leadingAnchor],[icon.topAnchor constraintEqualToAnchor:iconRow.topAnchor],[icon.bottomAnchor constraintEqualToAnchor:iconRow.bottomAnchor],[icon.widthAnchor constraintEqualToConstant:48],[icon.heightAnchor constraintEqualToConstant:48]]];
    UILabel *(^label)(NSString *,UIFontTextStyle,UIColor *)=^UILabel *(NSString *value,UIFontTextStyle style,UIColor *color){
        UILabel *l=[UILabel new];l.text=value;l.font=[UIFont preferredFontForTextStyle:style];l.adjustsFontForContentSizeCategory=YES;l.textColor=color;l.numberOfLines=0;l.lineBreakMode=NSLineBreakByWordWrapping;return l;
    };
    UILabel *title=label(heading,UIFontTextStyleTitle1,TDCyberText());title.accessibilityTraits|=UIAccessibilityTraitHeader;
    NSString *host=failure[@"host"]?:@"";
    UILabel *site=label(host,UIFontTextStyleHeadline,TDCyberInk());site.hidden=!host.length;
    UILabel *message=label(reason,UIFontTextStyleBody,TDCyberMuted());
    UILabel *detail=label([NSString stringWithFormat:@"%@: %ld",[self label:@"Mã lỗi" en:@"Error code"],(long)code],UIFontTextStyleFootnote,TDCyberMuted());
    BOOL retry=[self.failedPageURLs objectForKey:self.web]!=nil;
    UIButtonConfiguration *buttonConfig=[UIButtonConfiguration filledButtonConfiguration];
    buttonConfig.title=retry?[self label:@"Tải lại" en:@"Reload"]:[self label:@"Về trang chủ" en:@"Go to homepage"];
    buttonConfig.baseBackgroundColor=TDCyberInk();buttonConfig.baseForegroundColor=TDCyberBase();buttonConfig.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    buttonConfig.contentInsets=NSDirectionalEdgeInsetsMake(12,24,12,24);
    UIButton *button=[UIButton buttonWithConfiguration:buttonConfig primaryAction:nil];
    [button addTarget:self action:@selector(retryFailedPage) forControlEvents:UIControlEventTouchUpInside];
    UIView *buttonRow=[UIView new];button.translatesAutoresizingMaskIntoConstraints=NO;[buttonRow addSubview:button];
    [NSLayoutConstraint activateConstraints:@[[button.trailingAnchor constraintEqualToAnchor:buttonRow.trailingAnchor],[button.leadingAnchor constraintGreaterThanOrEqualToAnchor:buttonRow.leadingAnchor],[button.topAnchor constraintEqualToAnchor:buttonRow.topAnchor],[button.bottomAnchor constraintEqualToAnchor:buttonRow.bottomAnchor],[button.heightAnchor constraintGreaterThanOrEqualToConstant:44]]];
    UIStackView *stack=[[UIStackView alloc] initWithArrangedSubviews:@[iconRow,title,site,message,detail,buttonRow]];
    stack.axis=UILayoutConstraintAxisVertical;stack.spacing=12;stack.translatesAutoresizingMaskIntoConstraints=NO;
    [stack setCustomSpacing:24 afterView:iconRow];[stack setCustomSpacing:28 afterView:detail];
    [content addSubview:stack];
    NSLayoutConstraint *width=[stack.widthAnchor constraintEqualToAnchor:content.widthAnchor constant:-64];width.priority=UILayoutPriorityDefaultHigh;
    [NSLayoutConstraint activateConstraints:@[[stack.topAnchor constraintEqualToAnchor:content.topAnchor constant:64],[stack.bottomAnchor constraintEqualToAnchor:content.bottomAnchor constant:-40],[stack.centerXAnchor constraintEqualToAnchor:content.centerXAnchor],[stack.leadingAnchor constraintGreaterThanOrEqualToAnchor:content.leadingAnchor constant:24],[stack.trailingAnchor constraintLessThanOrEqualToAnchor:content.trailingAnchor constant:-24],[stack.widthAnchor constraintLessThanOrEqualToConstant:480],width]];
    scroll.hidden=self.tabOverview!=nil;
    if(self.tabOverview)[self.webContainer bringSubviewToFront:self.tabOverview];
    if(self.addressSuggestions)[self.webContainer bringSubviewToFront:self.addressSuggestions];
}
- (void)clearPageFailure:(WKWebView *)web {
    if(!web)return;
    [self.pageFailures removeObjectForKey:web];[self.failedPageURLs removeObjectForKey:web];web.accessibilityElementsHidden=NO;
    if(web==self.web)[self refreshPageError];
    [self refreshTabSyncButton];
}
- (void)recordPageFailure:(NSError *)error web:(WKWebView *)web retryURL:(NSURL *)retryURL {
    if(!web||![self.tabs containsObject:web]||self.closed||self.clearingBrowserData)return;
    NSURL *reported=error.userInfo[NSURLErrorFailingURLErrorKey];
    if(![reported isKindOfClass:NSURL.class])reported=nil;
    NSURL *target=TDHTTPS(reported.absoluteString?:@"")?:retryURL?:TDHTTPS(web.URL.absoluteString?:@"");
    if(retryURL)[self.failedPageURLs setObject:retryURL forKey:web];
    else [self.failedPageURLs removeObjectForKey:web];
    if(web==self.web){[self.cyberHome removeFromSuperview];self.cyberHome=nil;}
    [self.pageFailures setObject:@{@"host":target.host?:@"",@"url":target.absoluteString?:@"",@"domain":error.domain?:@"",@"code":@(error.code)} forKey:web];
    [self.tabPreviews removeObjectForKey:web];[self.previewRequests removeObjectForKey:web];
    if(web==self.web){
        [self.tabSync invalidateControlCapture];self.autoScriptQueue=nil;
        if(!self.address.isFirstResponder&&target)self.address.text=target.absoluteString;
        self.lastTaskStatus=nil;[self refreshStatus];
        if(!self.tabOverview&&!self.address.isFirstResponder)UIAccessibilityPostNotification(UIAccessibilityScreenChangedNotification,self.pageErrorView);
    }
    if(self.tabOverview)[self rebuildTabOverview];
    [self refreshPageProgress];
}
- (void)retryFailedPage {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData||!self.regionVisible||!self.web||self.pageErrorTab!=self.web||![self.pageFailures objectForKey:self.web])return;
    if([self.failedPageURLs objectForKey:self.web])[self reload];
    else [self goHome];
}
// Automatically prepare previously opened homepages sequentially using their
// retained WebViews and the standard HTTP cache. No speculative URL crawling,
// background batches, query tokens or verification flow pre-execution.
- (BOOL)canPreloadSavedHomeTab:(WKWebView *)tab {
    if(!tab||tab==self.web||tab.loading||tab.URL||[self.preloadAttempted containsObject:tab])return NO;
    NSURL *url=[self.deferredURLs objectForKey:tab];
    NSURLComponents *c=url?[NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO]:nil;
    return c&&[url isEqual:[self configuredHomeURL]]&&[c.scheme.lowercaseString isEqual:@"https"]&&c.host.length&&
        !c.user&&!c.password&&!c.query&&!c.fragment&&(!c.path.length||[c.path isEqual:@"/"]);
}
- (void)scheduleSavedHomePreload {
    if(self.preloadScheduled||self.closed||!self.regionVisible||self.foregroundInactive||self.preloadingTab)return;
    BOOL candidate=NO;for(WKWebView *tab in self.tabs)if([self canPreloadSavedHomeTab:tab]){candidate=YES;break;}
    if(!candidate)return;
    self.preloadScheduled=YES;
    __weak typeof(self) weakSelf=self;
    dispatch_async(dispatch_get_main_queue(),^{
        TDPrivateBrowser *owner=weakSelf;if(!owner)return;
        owner.preloadScheduled=NO;[owner preloadSavedHomeTab];
    });
}
- (void)preloadSavedHomeTab {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.fileReadInFlight||[self activeBrowserModal]||self.address.isFirstResponder||
       self.preloadingTab||self.web.loading||self.tabSync.isActive||self.running||self.paused||self.scriptInFlight||
       self.extensionContext||self.extensionLoading||UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
    if(NSProcessInfo.processInfo.lowPowerModeEnabled)return;
    for(WKWebView *tab in self.tabs){
        if(![self canPreloadSavedHomeTab:tab])continue;
        NSURL *url=[self.deferredURLs objectForKey:tab];
        self.preloadingTab=tab;self.preloadingURL=url;
        [self.preloadAttempted addObject:tab];
        [self.deferredURLs removeObjectForKey:tab];
        [self.suppressAutomaticOnce addObject:tab];
        [tab loadRequest:[NSURLRequest requestWithURL:url cachePolicy:NSURLRequestUseProtocolCachePolicy timeoutInterval:60]];
        if(self.tabOverview)[self rebuildTabOverview];return;
    }
}
- (void)cancelSavedHomePreload {
    WKWebView *tab=self.preloadingTab;NSURL *url=self.preloadingURL;
    self.preloadingTab=nil;self.preloadingURL=nil;
    if(tab&&tab!=self.web&&[self.tabs containsObject:tab]){
        if(url)[self.deferredURLs setObject:url forKey:tab];
        [tab stopLoading];[self.pendingGetURLs removeObjectForKey:tab];
        [self.suppressAutomaticOnce removeObject:tab];
    }
}
- (void)showTab:(WKWebView *)tab {
    if(!tab||![self.tabs containsObject:tab])return;
    [self hideTabOverview];
    if(tab==self.web)return;
    [self cancelURLImport];[self cancelFileImport];
    // Promoting an in-flight preload reuses the same request and document.
    NSURL *promotedURL=nil;
    if(tab==self.preloadingTab){promotedURL=self.preloadingURL;self.preloadingTab=nil;self.preloadingURL=nil;}
    else [self cancelSavedHomePreload];
    // Looking at a follower suspends dispatch without disabling the group.
    // The existing canSyncTabs guard permits only the visible leader to dispatch.
    [self.tabSync invalidateControlCapture];
    [self.address resignFirstResponder];[self hideAddressSuggestions];
    [self cancelPageDialog];
    [self capturePreview:self.web];
    // Park only a wait checkpoint; no background actions or automatic resume.
    if(self.running&&self.waiting)[self pauseRecipe];
    if(self.paused&&self.waiting&&self.recipeWeb==self.web){
        [self.pausedRecipes setObject:@{@"steps":self.steps,@"origin":self.approvedOrigin,@"index":@(self.stepIndex),@"remaining":@(self.waitRemaining)} forKey:self.web];
        [self finish:nil];
    }else if(self.running||self.paused)[self stopRecipe];
    self.documentEpoch++;
    if(!self.running&&!self.paused){
        self.lastTaskStatus=nil;
    }
    [self.cyberHome removeFromSuperview];self.cyberHome=nil;
    self.web=tab;
    for(WKWebView *view in self.tabs)view.hidden=view!=tab;
    NSURL *deferred=[self.deferredURLs objectForKey:tab];
    NSString *failedAddress=[self.pageFailures objectForKey:tab][@"url"];
    self.address.text=failedAddress.length?failedAddress:(deferred?:tab.URL?:promotedURL).absoluteString?:@"";
    [self refreshTabs];[self refreshStatus];[self refreshPageProgress];[self refreshTabSyncButton];
    if(deferred){[self.deferredURLs removeObjectForKey:tab];[tab loadRequest:[NSURLRequest requestWithURL:deferred]];}
    [self saveTabSession];[self scheduleSavedHomePreload];
}
- (WKWebViewConfiguration *)newTabConfiguration {
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    config.websiteDataStore=self.dataStore;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*))config.webExtensionController=self.extensionController;
#endif
    config.processPool=self.processPool;
    config.userContentController=[WKUserContentController new];
    config.preferences.javaScriptCanOpenWindowsAutomatically=NO;
    config.defaultWebpagePreferences.allowsContentJavaScript=YES;
    return config;
}
- (void)createTab:(NSURL *)url {
    if(self.closed||self.foregroundInactive||self.tabs.count>=TDMaxTabs)return;
    WKWebView *tab=[self attachTabWithConfiguration:[self newTabConfiguration]];
    if(!tab)return;
    if(url){[self.cyberHome removeFromSuperview];self.cyberHome=nil;[tab loadRequest:[NSURLRequest requestWithURL:url]];}
    else [self refreshCyberHome];
}
- (WKWebView *)attachTabWithConfiguration:(WKWebViewConfiguration *)config {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData||self.tabs.count>=TDMaxTabs)return nil;
    WKWebView *tab=[[WKWebView alloc] initWithFrame:CGRectZero configuration:config];
    tab.navigationDelegate=self;tab.UIDelegate=self;
    // Retain WebKit's native pan/pinch behavior. Do not override site viewport rules.
    tab.scrollView.scrollEnabled=YES;
    // This web view sits inside an already safe, bounded browser slot.
    tab.scrollView.contentInsetAdjustmentBehavior=UIScrollViewContentInsetAdjustmentNever;
    tab.scrollView.contentInset=UIEdgeInsetsZero;
    tab.scrollView.pinchGestureRecognizer.enabled=YES;
    [tab.scrollView.panGestureRecognizer addTarget:self action:@selector(syncPan:)];
    tab.translatesAutoresizingMaskIntoConstraints=NO;tab.hidden=YES;
    [self.tabs addObject:tab];[self.webContainer addSubview:tab];
    [NSLayoutConstraint activateConstraints:@[
        [tab.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],
        [tab.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor],
        [tab.topAnchor constraintEqualToAnchor:self.webContainer.topAnchor],
        [tab.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor]
    ]];
    if(!self.restoringTabs)[self showTab:tab];return tab;
}
- (void)addTab {[self createTab:nil];}
- (void)closeTab {[self closeSpecificTab:self.web];}
- (void)closeSpecificTab:(WKWebView *)tab {
    if(self.tabs.count<=1||!tab)return;
    if(tab==self.web)[self cancelPageDialog];
    if(tab==self.recipeWeb)[self stopRecipe];
    NSUInteger index=[self.tabs indexOfObjectIdenticalTo:tab];
    if(index==NSNotFound)return;
    BOOL wasActive=tab==self.web,overview=self.tabOverview!=nil;
    if(wasActive){[self cancelURLImport];[self cancelFileImport];}
    if(tab==self.preloadingTab){self.preloadingTab=nil;self.preloadingURL=nil;}
    [tab stopLoading];tab.navigationDelegate=nil;tab.UIDelegate=nil;[tab removeFromSuperview];
    [self.tabPreviews removeObjectForKey:tab];[self.previewRequests removeObjectForKey:tab];
    [self clearPageFailure:tab];
    [self.pendingGetURLs removeObjectForKey:tab];
    [self.restorableURLs removeObjectForKey:tab];[self.deferredURLs removeObjectForKey:tab];
    [self.tabSync removeTab:tab];[self.tabSync invalidateControlCapture];
    [self refreshTabSyncButton];
    [self.tabRecipes removeObjectForKey:tab];[self.pausedRecipes removeObjectForKey:tab];
    if(tab==self.executingScriptWeb){self.scriptRunToken++;self.scriptInFlight=NO;self.executingScriptWeb=nil;self.autoScriptQueue=nil;}
    [self.tabs removeObjectAtIndex:index];
    if(wasActive){self.web=nil;[self showTab:self.tabs[MIN(index,self.tabs.count-1)]];if(overview)[self showTabOverview];}
    else [self refreshTabs];
    [self saveTabSession];
}
- (NSDictionary *)recipeForID:(NSString *)identifier {
    if(!identifier.length)return nil;
    for(NSDictionary *recipe in self.recipeLibrary)if([recipe[@"id"] isEqual:identifier])return recipe;
    return nil;
}
- (NSDictionary *)selectedRecipe {
    NSDictionary *recipe=[self recipeForID:[self.tabRecipes objectForKey:self.web]];
    return self.web&&[recipe[@"origin"] isEqualToString:TDOrigin(self.web.URL)]?recipe:nil;
}
- (void)refreshRecipeLibrary:(TDBrowserList *)list {
    NSString *origin=TDOrigin(self.web.URL);
    NSUInteger index=[self.tabs indexOfObjectIdenticalTo:self.web];
    list.title=[NSString stringWithFormat:@"%@ · %lu",[self label:@"Kịch bản tab" en:@"Tab recipes"],(unsigned long)(index==NSNotFound?0:index+1)];
    NSDictionary *selected=[self selectedRecipe];
    BOOL resumable=(self.paused&&self.recipeWeb==self.web)||[self.pausedRecipes objectForKey:self.web]!=nil;
    BOOL stoppable=(self.recipeWeb==self.web&&(self.running||self.paused))||resumable;
    NSMutableArray *rows=[NSMutableArray array],*lengths=[NSMutableArray array],*titles=[NSMutableArray array];
    [titles addObject:[self label:@"Tab hiện tại" en:@"Current tab"]];[lengths addObject:@1];
    [rows addObject:@{@"title":self.web.URL.host?:[self label:@"Chưa mở website" en:@"No website"],@"detail":selected?[NSString stringWithFormat:@"%@ · %lu %@",selected[@"name"],(unsigned long)[selected[@"steps"] count],[self label:@"bước" en:@"steps"]]:[self label:@"Chưa gán kịch bản" en:@"No assigned recipe"],@"icon":@"globe",@"packageRow":@YES,@"disabled":@YES}];
    [titles addObject:[self label:@"Kịch bản" en:@"Recipe"]];NSUInteger before=rows.count;
    if(selected)[rows addObject:@{@"title":[self label:@"Chỉnh sửa kịch bản" en:@"Edit recipe"],@"icon":@"pencil",@"packageRow":@YES,@"action":@"edit",@"disabled":@(!origin.length||!self.libraryURL||self.scriptInFlight)}];
    [rows addObject:@{@"title":[self label:@"Tạo kịch bản mới" en:@"New recipe"],@"icon":@"plus.circle",@"packageRow":@YES,@"action":@"new",@"disabled":@(!origin.length||self.recipeLibrary.count>=50||!self.libraryURL||self.scriptInFlight)}];
    if(selected&&!stoppable)[rows addObject:@{@"title":[self label:@"Chạy kịch bản" en:@"Run recipe"],@"icon":@"play.circle",@"iconColor":UIColor.systemGreenColor,@"packageRow":@YES,@"action":@"run",@"disabled":@(self.scriptInFlight||self.web.loading)}];
    [lengths addObject:@(rows.count-before)];
    if(stoppable){
        [titles addObject:[self label:@"Tác vụ" en:@"Task"]];before=rows.count;
        if(resumable)[rows addObject:@{@"title":[self label:@"Tiếp tục" en:@"Resume"],@"icon":@"play.circle",@"packageRow":@YES,@"action":@"resume"}];
        [rows addObject:@{@"title":[self label:@"Dừng tác vụ" en:@"Stop task"],@"icon":@"stop.circle",@"iconColor":UIColor.systemRedColor,@"packageRow":@YES,@"destructive":@YES,@"action":@"stop"}];
        [lengths addObject:@(rows.count-before)];
    }
    [titles addObject:[NSString stringWithFormat:@"%@ (%lu)",[self label:@"Kịch bản đã lưu" en:@"Saved recipes"],(unsigned long)self.recipeLibrary.count]];
    [lengths addObject:@(MAX((NSUInteger)1,self.recipeLibrary.count))];
    for(NSDictionary *record in self.recipeLibrary){
        BOOL assigned=[record[@"id"] isEqual:[self.tabRecipes objectForKey:self.web]];
        [rows addObject:@{@"title":record[@"name"],@"detail":[NSString stringWithFormat:@"%@ · %lu %@",record[@"origin"],(unsigned long)[record[@"steps"] count],[self label:@"bước" en:@"steps"]],@"icon":@"list.bullet.rectangle",@"packageRow":@YES,@"checked":@(assigned),@"action":@"record",@"record":record}];
    }
    if(!self.recipeLibrary.count)[rows addObject:@{@"title":[self label:@"Chưa có kịch bản" en:@"No saved recipes"],@"icon":@"tray",@"packageRow":@YES,@"disabled":@YES}];
    list.rows=rows;list.sectionLengths=lengths;list.sectionTitles=titles;[list.tableView reloadData];
}
- (BOOL)canSyncTabs {
    return self.web&&![self.pageFailures objectForKey:self.web]&&self.tabSync.isActive&&self.web==self.tabSync.leader&&self.tabSync.targetCount>0&&self.regionVisible&&!self.closed&&!self.foregroundInactive&&!self.clearingBrowserData&&
        !self.running&&!self.paused&&!self.scriptInFlight&&!self.importPicker&&!self.pendingImportURL&&!self.fileReadInFlight&&!self.packageDownload&&!self.extensionLoading&&!self.tabOverview&&!self.address.isFirstResponder&&![self activeBrowserModal]&&UIApplication.sharedApplication.applicationState==UIApplicationStateActive;
}
- (void)startTabSyncControlTimer {
    if(self.tabSyncControlTimer.isValid||!self.tabSync.isActive||self.closed||!self.regionVisible||self.foregroundInactive)return;
    __weak typeof(self) weakSelf=self;
    self.tabSyncControlTimer=[NSTimer timerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *timer){
        TDPrivateBrowser *owner=weakSelf;if(!owner||owner.closed||!owner.tabSync.isActive){[timer invalidate];return;}
        if([owner canSyncTabs]){
            [owner.tabSync pollControlsFrom:owner.web];
        }
    }];
    [[NSRunLoop mainRunLoop] addTimer:self.tabSyncControlTimer forMode:NSRunLoopCommonModes];
}
- (void)suspendTabSyncTimer {
    [self.tabSyncControlTimer invalidate];self.tabSyncControlTimer=nil;
    [self.tabSync invalidateControlCapture];
}
- (void)pauseTabSync {
    [self suspendTabSyncTimer];[self.tabSync pause];
    [self refreshTabSyncButton];
}
- (void)refreshTabSyncButton {
    BOOL enabled=self.tabSync.isActive;
    WKWebView *leader=self.tabSync.leader;
    NSUInteger followers=self.tabSync.targetCount;
    NSUInteger groupCount=followers+(leader?1:0);
    // Enabled is the user's persistent group toggle, not an individual mirror event.
    BOOL ready=enabled&&leader&&self.web==leader&&followers>0&&![self.pageFailures objectForKey:leader];
    UIColor *activeColor=[UIColor colorWithRed:0.09 green:0.47 blue:0.28 alpha:1];
    UIColor *waitingColor=[UIColor colorWithRed:0.57 green:0.33 blue:0.06 alpha:1];
    self.syncButton.backgroundColor=enabled?(ready?activeColor:waitingColor):UIColor.clearColor;
    self.syncButton.tintColor=enabled?UIColor.whiteColor:self.view.tintColor;
    [self.syncButton setTitleColor:enabled?UIColor.whiteColor:self.view.tintColor forState:UIControlStateNormal];
    [self.syncButton setTitle:enabled?[NSString stringWithFormat:@" %lu",(unsigned long)groupCount]:@"" forState:UIControlStateNormal];
    self.syncButton.titleLabel.font=[UIFont monospacedDigitSystemFontOfSize:13 weight:UIFontWeightSemibold];
    NSString *symbol=!enabled?@"rectangle.2.swap":ready?@"rectangle.2.swap":@"pause.circle";
    UIImageSymbolConfiguration *config=[UIImageSymbolConfiguration configurationWithPointSize:19 weight:UIImageSymbolWeightMedium];
    UIImage *image=[UIImage systemImageNamed:symbol withConfiguration:config]?:[UIImage systemImageNamed:@"arrow.triangle.2.circlepath" withConfiguration:config];
    [self.syncButton setImage:[image imageWithRenderingMode:UIImageRenderingModeAlwaysTemplate] forState:UIControlStateNormal];
    NSString *status=!enabled?[self label:@"Đã tắt" en:@"Off"]:
      !leader?[self label:@"Đang bật · chưa chọn tab chính" en:@"On · no leader"]:
      !followers?[self label:@"Đang bật · chưa có tab phụ" en:@"On · no followers"]:
      self.web!=leader?[self label:@"Đang bật · trở về tab chính" en:@"On · return to leader"]:
      [self.pageFailures objectForKey:leader]?[self label:@"Đang bật · tab chính gặp lỗi" en:@"On · leader page failed"]:
      [self label:@"Đang bật · sẵn sàng đồng bộ" en:@"On · ready to synchronize"];
    self.syncButton.accessibilityValue=enabled?[NSString stringWithFormat:@"%@ · %lu %@",status,(unsigned long)groupCount,[self label:@"tab" en:@"tabs"]]:status;
    if(enabled)self.syncButton.accessibilityTraits|=UIAccessibilityTraitSelected;
    else self.syncButton.accessibilityTraits&=~UIAccessibilityTraitSelected;
}
- (void)mirrorTabAction:(TDTabSyncAction)action URL:(NSURL *)url {
    if(![self canSyncTabs])return;
    NSUInteger count=[self.tabSync mirrorAction:action source:self.web URL:url];
    if(action==TDTabSyncOpen&&count)for(WKWebView *tab in self.tabSync.selectedTabs)[self.deferredURLs removeObjectForKey:tab];
    if(count<self.tabSync.targetCount){
        [self notice:[NSString stringWithFormat:@"%@ %lu/%lu",[self label:@"Đồng bộ" en:@"Synced"],(unsigned long)count,(unsigned long)self.tabSync.targetCount]];
    }
}
- (void)syncPan:(UIPanGestureRecognizer *)pan {
    if(![self canSyncTabs]||pan!=self.web.scrollView.panGestureRecognizer)return;
    if(pan.state==UIGestureRecognizerStateChanged||pan.state==UIGestureRecognizerStateEnded)[self.tabSync mirrorScrollFrom:self.web];
}
- (void)refreshTabSync:(TDBrowserList *)list {
    NSUInteger leader=[self.tabs indexOfObjectIdenticalTo:self.tabSync.leader];
    NSString *leaderText=leader==NSNotFound?@"—":[NSString stringWithFormat:@"Tab %lu · %@",(unsigned long)leader+1,self.tabSync.leader.URL.host?:@"—"];
    BOOL active=self.tabSync.isActive;
    NSUInteger groupCount=self.tabSync.targetCount+(self.tabSync.leader?1:0);
    BOOL canStart=self.tabSync.targetCount>0&&self.tabSync.leader==self.web&&!self.running&&!self.paused&&!self.scriptInFlight&&!self.tabOverview;
    NSString *status=active?(!self.tabSync.leader?[self label:@"Đang bật · chọn tab chính" en:@"On · choose leader"]:!self.tabSync.targetCount?[self label:@"Đang bật · thêm tab phụ" en:@"On · add followers"]:self.web==self.tabSync.leader?[self label:@"Đang bật" en:@"On"]:[self label:@"Đang bật · trở về tab chính để tiếp tục" en:@"On · return to leader to continue"]):
      !self.tabSync.targetCount?[self label:@"Chưa chọn tab phụ" en:@"No followers selected"]:
      self.tabSync.leader!=self.web?[self label:@"Hãy mở tab chính trước" en:@"Open the leader first"]:
      !canStart?[self label:@"Dừng tác vụ hoặc đóng quản lý tab trước" en:@"Stop tasks or close tab overview first"]:
      [self label:@"Đã chọn tab · chưa bật đồng bộ" en:@"Tabs selected · synchronization off"];
    if(active)status=[NSString stringWithFormat:@"%@ · %lu %@",status,(unsigned long)groupCount,[self label:@"tab trong nhóm" en:@"tabs in group"]];
    NSMutableArray *rows=[NSMutableArray arrayWithArray:@[
      @{@"title":[self label:@"Tab điều khiển" en:@"Leader tab"],@"detail":leaderText,@"disabled":@YES},
      @{@"title":[self label:@"Dùng tab hiện tại làm chính" en:@"Make current tab leader"],@"action":@"leader",@"disabled":@(self.tabSync.leader==self.web)},
      @{@"title":[self label:@"Đồng bộ nhóm" en:@"Group synchronization"],@"detail":status,@"detailColor":active?UIColor.systemGreenColor:UIColor.secondaryLabelColor,@"toggle":@(active),@"action":@"toggle",@"disabled":@(!active&&!canStart)}
    ]];
    NSMutableArray *selectedRows=[NSMutableArray array],*availableRows=[NSMutableArray array];
    for(WKWebView *tab in self.tabs){
        if(tab==self.tabSync.leader)continue;
        NSUInteger i=[self.tabs indexOfObjectIdenticalTo:tab];BOOL selected=[self.tabSync containsTarget:tab];
        NSString *title=[NSString stringWithFormat:@"Tab %lu · %@",(unsigned long)i+1,tab.title.length?tab.title:(tab.URL.host?:[self label:@"Tab mới" en:@"New tab"])];
        NSString *detail=tab.URL.host?:[self.deferredURLs objectForKey:tab].host?:@"—";
        if(selected){
            NSURLComponents *parts=tab.URL?[NSURLComponents componentsWithURL:tab.URL resolvingAgainstBaseURL:NO]:nil;
            NSURL *leaderURL=self.tabSync.leader.URL;
            NSURLComponents *leaderParts=leaderURL?[NSURLComponents componentsWithURL:leaderURL resolvingAgainstBaseURL:NO]:nil;
            NSString *reason;
            if(!active)reason=[self label:@"Đã chọn · nhóm đang tắt" en:@"Selected · group off"];
            else if([self.deferredURLs objectForKey:tab]||!tab.URL)reason=[self label:@"Chưa mở trang" en:@"Page not opened"];
            else if(tab.loading||self.tabSync.leader.loading)reason=[self label:@"Đang tải" en:@"Loading"];
            else if(parts.query||parts.fragment||leaderParts.query||leaderParts.fragment)reason=[self label:@"URL có tham số · không sao chép" en:@"URL parameters · not mirrored"];
            else if(![tab.URL isEqual:leaderURL])reason=[self label:@"Khác trang · không đồng bộ cuộn" en:@"Different page · scroll not mirrored"];
            else reason=[self label:@"Cùng trang · hỗ trợ cuộn" en:@"Same page · scroll supported"];
            detail=[NSString stringWithFormat:@"%@ · %@",detail,reason];
        }
        [(selected?selectedRows:availableRows) addObject:@{@"title":title,@"detail":detail,@"checked":@(selected),@"action":@"member",@"tabIndex":@(i)}];
    }
    if(!selectedRows.count)[selectedRows addObject:@{@"title":[self label:@"Chưa có tab phụ" en:@"No followers"],@"disabled":@YES}];
    if(availableRows.count)[availableRows insertObject:@{@"title":[self label:@"Chọn tất cả tab phụ" en:@"Select all followers"],@"action":@"all"} atIndex:0];
    else [availableRows addObject:@{@"title":[self label:@"Không còn tab để thêm" en:@"No remaining tabs"],@"disabled":@YES}];
    [rows addObjectsFromArray:selectedRows];[rows addObjectsFromArray:availableRows];
    [rows addObject:@{@"title":[self label:@"Hủy nhóm đồng bộ" en:@"Clear group"],@"action":@"clear",@"destructive":@YES,@"disabled":@(!active&&!self.tabSync.targetCount)}];
    list.sectionTitles=@[[self label:@"Điều khiển" en:@"Controls"],[NSString stringWithFormat:@"%@ (%lu)",[self label:@"Tab được đồng bộ" en:@"Selected followers"],(unsigned long)self.tabSync.targetCount],[self label:@"Tab có thể thêm" en:@"Available tabs"],[self label:@"Hủy đồng bộ" en:@"Remove synchronization"]];
    list.sectionLengths=@[@3,@(selectedRows.count),@(availableRows.count),@1];
    list.rows=rows;[list.tableView reloadData];
}
- (void)showTabSync {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||[self activeBrowserModal])return;
    [self.address resignFirstResponder];
    if(!self.tabSync.leader&&!self.tabSync.isActive)[self.tabSync setLeaderTab:self.web];
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=[self label:@"Đồng bộ tab" en:@"Tab synchronization"];
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData||index>=page.rows.count)return;
        NSDictionary *row=page.rows[index];NSString *action=row[@"action"];
        if([action isEqual:@"leader"]){[o.tabSync setLeaderTab:o.web];[o refreshTabSyncButton];}
        else if([action isEqual:@"toggle"]){
            if(o.tabSync.isActive)[o pauseTabSync];
            else if(o.tabSync.leader==o.web&&!o.running&&!o.paused&&!o.scriptInFlight&&!o.tabOverview){
                if([o.tabSync start]){[o refreshTabSyncButton];[o startTabSyncControlTimer];}
            }
        }else if([action isEqual:@"all"]){[o.tabSync selectAllFrom:o.tabs];[o refreshTabSyncButton];}
        else if([action isEqual:@"clear"]){[o pauseTabSync];[o.tabSync reset];[o.tabSync setLeaderTab:o.web];}
        else if([action isEqual:@"member"]){
            NSUInteger tabIndex=[row[@"tabIndex"] unsignedIntegerValue];
            if(tabIndex<o.tabs.count){[o.tabSync toggleTarget:o.tabs[tabIndex]];[o refreshTabSyncButton];}
        }
        [o refreshTabSync:page];
    };
    [self refreshTabSync:list];
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];
}
- (void)showRecipeEditor {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||[self activeBrowserModal])return;
    [self.address resignFirstResponder];
    if(self.running&&self.waiting)[self pauseRecipe];
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;__weak WKWebView *tab=self.web;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.foregroundInactive||o.web!=tab)return;
        if(index>=page.rows.count)return;
        NSDictionary *row=page.rows[index];NSString *action=row[@"action"];
        if([row[@"disabled"] boolValue])return;
        if([action isEqual:@"edit"]&&[o selectedRecipe]&&TDOrigin(tab.URL).length&&!o.scriptInFlight)[o editRecipe:[o selectedRecipe] from:page tabOnly:YES];
        else if([action isEqual:@"new"]&&TDOrigin(tab.URL).length&&o.recipeLibrary.count<50&&!o.scriptInFlight)[o editRecipe:nil from:page];
        else if([action isEqual:@"run"]&&[o selectedRecipe]){
            [o discardTabRecipe];[page.navigationController dismissViewControllerAnimated:YES completion:^{if(o.web==tab)[o startRecipe];}];
        }else if([action isEqual:@"resume"]){[page.navigationController dismissViewControllerAnimated:YES completion:^{if(o.web==tab)[o resumeTabRecipe];}];}
        else if([action isEqual:@"stop"]){[o discardTabRecipe];[o refreshRecipeLibrary:page];}
        else if([action isEqual:@"record"]&&[o.recipeLibrary containsObject:row[@"record"]])[o showRecipeRecord:row[@"record"] from:page];
    };
    [self refreshRecipeLibrary:list];
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];
}
- (void)showRecipeRecord:(NSDictionary *)record from:(TDBrowserList *)list {
    UIAlertController *menu=[UIAlertController alertControllerWithTitle:record[@"name"] message:record[@"origin"] preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;__weak WKWebView *tab=self.web;
    BOOL same=[record[@"origin"] isEqualToString:TDOrigin(tab.URL)];
    UIAlertAction *assign=[UIAlertAction actionWithTitle:[self label:@"Gán cho tab này" en:@"Assign to this tab"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;if(!o||o.closed||o.foregroundInactive||o.web!=tab||![record[@"origin"] isEqualToString:TDOrigin(tab.URL)]||![o.recipeLibrary containsObject:record])return;
        [o discardTabRecipe];[o.tabRecipes setObject:record[@"id"] forKey:tab];[o saveTabSession];[o refreshRecipeLibrary:weakList];
    }];
    assign.enabled=same;[menu addAction:assign];
    UIAlertAction *run=[UIAlertAction actionWithTitle:[self label:@"Chạy trên tab này" en:@"Run on this tab"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;if(!o||o.closed||o.foregroundInactive||o.web!=tab||![record[@"origin"] isEqualToString:TDOrigin(tab.URL)]||![o.recipeLibrary containsObject:record])return;
        [o discardTabRecipe];[o.tabRecipes setObject:record[@"id"] forKey:tab];[o saveTabSession];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,350*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
            if(o.closed||o.foregroundInactive||o.web!=tab)return;
            [weakList.navigationController dismissViewControllerAnimated:YES completion:^{if(o.web==tab)[o startRecipe];}];
        });
    }];
    run.enabled=same&&!self.scriptInFlight&&!tab.loading;[menu addAction:run];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Chỉnh sửa" en:@"Edit"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;if(!o||!page)return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,350*NSEC_PER_MSEC),dispatch_get_main_queue(),^{if(!o.closed&&!o.foregroundInactive&&page.view.window)[o editRecipe:record from:page];});
    }]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Bỏ gán khỏi tab" en:@"Unassign from tab"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;if(o.web!=tab)return;
        if([[o.tabRecipes objectForKey:tab] isEqual:record[@"id"]]){[o discardTabRecipe];[o.tabRecipes removeObjectForKey:tab];[o saveTabSession];[o refreshRecipeLibrary:weakList];}
    }]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Xóa kịch bản" en:@"Delete recipe"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;NSUInteger i=[o.recipeLibrary indexOfObject:record];if(!o||i==NSNotFound)return;
        [o.recipeLibrary removeObjectAtIndex:i];if(![o saveLibrary]){[o.recipeLibrary insertObject:record atIndex:i];[o notice:[o label:@"Không lưu được" en:@"Could not save"]];return;}
        for(WKWebView *t in o.tabs)if([[o.tabRecipes objectForKey:t] isEqual:record[@"id"]]){
            if(t==o.recipeWeb)[o stopRecipe];[o.pausedRecipes removeObjectForKey:t];[o.tabRecipes removeObjectForKey:t];
        }
        [o saveTabSession];[o refreshRecipeLibrary:weakList];
    }]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [list presentViewController:menu animated:YES completion:nil];
}
- (void)editRecipe:(NSDictionary *)record from:(TDBrowserList *)list {
    [self editRecipe:record from:list tabOnly:NO];
}
- (void)editRecipe:(NSDictionary *)record from:(TDBrowserList *)list tabOnly:(BOOL)tabOnly {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData||self.scriptInFlight||(!record&&!TDOrigin(self.web.URL).length))return;
    NSString *origin=record?record[@"origin"]:TDOrigin(self.web.URL);
    if(tabOnly&&(!self.web||![origin isEqual:TDOrigin(self.web.URL)]))return;
    NSMutableArray *steps=record?[record[@"steps"] mutableCopy]:[NSMutableArray array];
    NSUInteger tabIndex=[self.tabs indexOfObjectIdenticalTo:self.web];
    BOOL shared=NO;
    if(tabOnly&&record)for(WKWebView *t in self.tabs){
        if(t!=self.web&&[[self.tabRecipes objectForKey:t] isEqual:record[@"id"]]){shared=YES;break;}
    }
    BOOL needsSlot=!record||shared;
    if(needsSlot&&self.recipeLibrary.count>=50){
        UIAlertController *full=[UIAlertController alertControllerWithTitle:[self label:@"Thư viện đã đầy" en:@"Recipe library full"]
            message:[self label:@"Xóa một kịch bản không dùng trước khi tạo bản riêng cho tab." en:@"Delete an unused recipe before creating a separate tab recipe."] preferredStyle:UIAlertControllerStyleAlert];
        [full addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];
        [list presentViewController:full animated:YES completion:nil];return;
    }
    __block NSString *name=record?record[@"name"]:[self label:@"Kịch bản mới" en:@"New recipe"];
    if(shared){
        NSString *suffix=[NSString stringWithFormat:@" · Tab %lu",(unsigned long)tabIndex+1];
        if(name.length+suffix.length>80)name=[name substringToIndex:80-suffix.length];
        name=[name stringByAppendingString:suffix];
    }
    TDBrowserList *editor=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    editor.title=tabOnly?[NSString stringWithFormat:@"%@ %lu",[self label:@"Chỉnh sửa tab" en:@"Edit tab"],(unsigned long)tabIndex+1]:[self label:@"Chỉnh sửa kịch bản" en:@"Edit recipe"];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakEditor=editor;__weak TDBrowserList *weakList=list;__weak WKWebView *tab=self.web;
    void (^refresh)(void)=^{
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakEditor;if(!o||!page)return;
        NSMutableArray *rows=[NSMutableArray arrayWithArray:@[@{@"title":[o label:@"Tên kịch bản" en:@"Recipe name"],@"detail":name},
          @{@"title":origin,@"detail":tabOnly?[o label:@"Chỉ áp dụng thay đổi cho tab này" en:@"Changes apply only to this tab"]:[o label:@"Chỉnh sửa trong thư viện" en:@"Editing library recipe"],@"disabled":@YES}]];
        for(NSUInteger i=0;i<steps.count;i++){
            NSDictionary *step=steps[i];NSString *kind=step[@"kind"];
            NSString *title=[kind isEqual:@"wait"]?[o label:@"Chờ" en:@"Wait"]:[kind isEqual:@"scroll"]?[o label:@"Cuộn" en:@"Scroll"]:@"Click";
            NSString *detail=[kind isEqual:@"wait"]?[NSString stringWithFormat:@"%@ s",step[@"seconds"]]:[kind isEqual:@"scroll"]?[NSString stringWithFormat:@"%@ px",step[@"pixels"]]:step[@"selector"];
            [rows addObject:@{@"title":[NSString stringWithFormat:@"%lu. %@",(unsigned long)i+1,title],@"detail":detail}];
        }
        [rows addObjectsFromArray:@[@{@"title":[o label:@"+ Chờ" en:@"+ Wait"],@"disabled":@(steps.count>=20)},@{@"title":[o label:@"+ Cuộn" en:@"+ Scroll"],@"disabled":@(steps.count>=20)},@{@"title":@"+ Click",@"disabled":@(steps.count>=20)},@{@"title":[o label:@"Lưu kịch bản" en:@"Save recipe"]}]];
        page.rows=rows;[page.tableView reloadData];
    };
    editor.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakEditor;if(!o||!page||o.closed||o.foregroundInactive)return;
        if(index==0){
            UIAlertController *alert=[UIAlertController alertControllerWithTitle:[o label:@"Tên kịch bản" en:@"Recipe name"] message:nil preferredStyle:UIAlertControllerStyleAlert];
            [alert addTextFieldWithConfigurationHandler:^(UITextField *field){field.text=name;}];
            __weak UIAlertController *weakAlert=alert;
            [alert addAction:[UIAlertAction actionWithTitle:[o label:@"Lưu" en:@"Save"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){(void)a;NSString *value=[weakAlert.textFields.firstObject.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];if(value.length&&value.length<=80){name=value;refresh();}}]];
            [alert addAction:[UIAlertAction actionWithTitle:[o label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];[page presentViewController:alert animated:YES completion:nil];return;
        }
        if(index>=2&&index<steps.count+2){[o editRecipeStep:steps index:index-2 kind:steps[index-2][@"kind"] list:page refresh:refresh];return;}
        if(index>=steps.count+2&&index<steps.count+5){if(steps.count<20)[o editRecipeStep:steps index:NSNotFound kind:@[@"wait",@"scroll",@"click"][index-steps.count-2] list:page refresh:refresh];return;}
        if(index!=steps.count+5)return;
        if(o.clearingBrowserData||o.scriptInFlight)return;
        if(tabOnly&&(!tab||o.web!=tab||![origin isEqual:TDOrigin(tab.URL)]||
            (record&&![[o.tabRecipes objectForKey:tab] isEqual:record[@"id"]])))return;
        if(!TDValidRecipe(steps)||!name.length||name.length>80){
            UIAlertController *error=[UIAlertController alertControllerWithTitle:[o label:@"Kịch bản không hợp lệ" en:@"Invalid recipe"] message:[o label:@"1–20 bước; tổng thời gian chờ tối đa 600 giây." en:@"1–20 steps; total wait at most 600 seconds."] preferredStyle:UIAlertControllerStyleAlert];
            [error addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];[page presentViewController:error animated:YES completion:nil];return;
        }
        NSUInteger i=record?[o.recipeLibrary indexOfObject:record]:NSNotFound;
        if(record&&i==NSNotFound)return;
        // Copy on write when another live/restored tab references the same recipe.
        // Never mutate or cancel that other tab's configuration/checkpoint.
        BOOL fork=NO;
        if(tabOnly&&record)for(WKWebView *t in o.tabs){
            if(t!=tab&&[[o.tabRecipes objectForKey:t] isEqual:record[@"id"]]){fork=YES;break;}
        }
        BOOL insert=!record||fork;
        if(insert&&o.recipeLibrary.count>=50){
            UIAlertController *full=[UIAlertController alertControllerWithTitle:[o label:@"Thư viện đã đầy" en:@"Recipe library full"] message:[o label:@"Không đủ chỗ để lưu kịch bản riêng." en:@"No room for a separate recipe."] preferredStyle:UIAlertControllerStyleAlert];
            [full addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];[page presentViewController:full animated:YES completion:nil];return;
        }
        NSDictionary *saved=@{@"id":insert?NSUUID.UUID.UUIDString:record[@"id"],@"name":name,@"origin":origin,@"steps":[steps copy]};
        if(insert)[o.recipeLibrary addObject:saved];else o.recipeLibrary[i]=saved;
        if(![o saveLibrary]){
            if(insert)[o.recipeLibrary removeLastObject];else o.recipeLibrary[i]=record;
            UIAlertController *error=[UIAlertController alertControllerWithTitle:[o label:@"Không lưu được kịch bản" en:@"Could not save recipe"] message:nil preferredStyle:UIAlertControllerStyleAlert];
            [error addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];[page presentViewController:error animated:YES completion:nil];return;
        }
        if(record&&!fork)for(WKWebView *t in o.tabs)if([[o.tabRecipes objectForKey:t] isEqual:record[@"id"]]){
            if(t==o.recipeWeb)[o stopRecipe];[o.pausedRecipes removeObjectForKey:t];
        }
        // A library edit of an existing unassigned recipe must not switch the tab.
        if((tabOnly||!record)&&tab&&o.web==tab&&[origin isEqual:TDOrigin(tab.URL)]){
            [o discardTabRecipe];[o.tabRecipes setObject:saved[@"id"] forKey:tab];
        }
        [o saveTabSession];[o refreshRecipeLibrary:weakList];[page.navigationController popViewControllerAnimated:YES];
    };
    refresh();[list.navigationController pushViewController:editor animated:YES];
}
- (void)editRecipeStep:(NSMutableArray *)steps index:(NSUInteger)index kind:(NSString *)kind list:(TDBrowserList *)list refresh:(void (^)(void))refresh {
    BOOL existing=index!=NSNotFound&&index<steps.count;BOOL wait=[kind isEqual:@"wait"],scroll=[kind isEqual:@"scroll"];
    NSString *key=wait?@"seconds":scroll?@"pixels":@"selector";
    NSString *title=wait?[self label:@"Chờ (1–120 giây)" en:@"Wait (1–120 seconds)"]:scroll?[self label:@"Cuộn (-4000…4000 px)" en:@"Scroll (-4000…4000 px)"]:[self label:@"CSS selector (xác nhận từng click)" en:@"CSS selector (confirm each click)"];
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:title message:nil preferredStyle:UIAlertControllerStyleAlert];
    [alert addTextFieldWithConfigurationHandler:^(UITextField *field){field.text=existing?[steps[index][key] description]:wait?@"30":scroll?@"400":@"";field.keyboardType=wait?UIKeyboardTypeNumberPad:scroll?UIKeyboardTypeNumbersAndPunctuation:UIKeyboardTypeDefault;field.autocorrectionType=UITextAutocorrectionTypeNo;field.autocapitalizationType=UITextAutocapitalizationTypeNone;}];
    __weak UIAlertController *weakAlert=alert;
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Lưu bước" en:@"Save step"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;NSString *text=[weakAlert.textFields.firstObject.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];id value=text;
        if(wait||scroll){NSScanner *scanner=[NSScanner scannerWithString:text?:@""];NSInteger n=0;if(![scanner scanInteger:&n]||!scanner.isAtEnd)return;value=@(n);}
        NSDictionary *step=@{@"kind":kind,key:value?:@""};if(!TDValidRecipe(@[step]))return;
        if(existing)steps[index]=step;else if(steps.count<20)[steps addObject:step];refresh();
    }]];
    if(existing){
        if(index>0)[alert addAction:[UIAlertAction actionWithTitle:[self label:@"Di chuyển lên" en:@"Move up"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){(void)a;[steps exchangeObjectAtIndex:index withObjectAtIndex:index-1];refresh();}]];
        if(index+1<steps.count)[alert addAction:[UIAlertAction actionWithTitle:[self label:@"Di chuyển xuống" en:@"Move down"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){(void)a;[steps exchangeObjectAtIndex:index withObjectAtIndex:index+1];refresh();}]];
        [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Xóa bước" en:@"Delete step"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){(void)a;[steps removeObjectAtIndex:index];refresh();}]];
    }
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [list presentViewController:alert animated:YES completion:nil];
}
- (void)discardTabRecipe {
    if(self.web==self.recipeWeb)[self stopRecipe];
    [self.pausedRecipes removeObjectForKey:self.web];
}
- (void)resumeTabRecipe {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.extensionLoading||self.tabOverview||[self activeBrowserModal])return;
    [self.tabSync invalidateControlCapture];
    if(self.paused&&self.web==self.recipeWeb){[self resumeRecipe];return;}
    NSDictionary *checkpoint=[self.pausedRecipes objectForKey:self.web];
    if(!checkpoint||self.running||self.paused||self.scriptInFlight||self.web.loading||self.closed||!self.regionVisible||self.foregroundInactive||
       ![checkpoint[@"origin"] isEqual:TDOrigin(self.web.URL)])return;
    self.steps=checkpoint[@"steps"];self.approvedOrigin=checkpoint[@"origin"];self.stepIndex=[checkpoint[@"index"] unsignedIntegerValue];
    self.waitRemaining=[checkpoint[@"remaining"] doubleValue];self.recipeWeb=self.web;self.waiting=YES;self.paused=YES;
    [self.pausedRecipes removeObjectForKey:self.web];[self resumeRecipe];
}
- (void)loadBrowserPreferences {
    self.historyEntries=[NSMutableArray array];self.historyEnabled=YES;self.restoreTabsEnabled=YES;
    self.encryptedDNSMode=0;
    self.searchEngineID=@"google";
    self.homepageURL=nil; // Default startup is the local Cyber Neon start page.
    NSURL *root=[NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:NULL];
    NSURL *dir=[root URLByAppendingPathComponent:@"TeleDriveBrowserHistory" isDirectory:YES];
    if(!dir||![NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:@{NSFileProtectionKey:NSFileProtectionComplete} error:NULL])return;
    [dir setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:NULL];
    self.historyURL=[dir URLByAppendingPathComponent:[self.accountScope stringByAppendingString:@".json"]];
    if(![NSFileManager.defaultManager fileExistsAtPath:self.historyURL.path])return;
    NSNumber *size=nil;
    if(![self.historyURL getResourceValue:&size forKey:NSURLFileSizeKey error:NULL]||size.unsignedLongLongValue>4194304){self.historyURL=nil;return;}
    NSData *data=[NSData dataWithContentsOfURL:self.historyURL options:0 error:NULL];
    id state=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
    if(![state isKindOfClass:NSDictionary.class]||![state[@"entries"] isKindOfClass:NSArray.class]){self.historyURL=nil;return;}
    if([state[@"encryptedDNS"] isKindOfClass:NSNumber.class]&&[state[@"encryptedDNS"] unsignedIntegerValue]<=2)
        self.encryptedDNSMode=[state[@"encryptedDNS"] unsignedIntegerValue];
    if([state[@"enabled"] isKindOfClass:NSNumber.class])self.historyEnabled=[state[@"enabled"] boolValue];
    if([state[@"restore"] isKindOfClass:NSNumber.class])self.restoreTabsEnabled=[state[@"restore"] boolValue];
    if([state[@"searchEngine"] isKindOfClass:NSString.class])self.searchEngineID=TDSearchEngine(state[@"searchEngine"])[@"id"];
    if([state[@"homepage"] isKindOfClass:NSString.class]&&[state[@"homepage"] length]<=2048){
        NSURL *home=TDHTTPS(state[@"homepage"]);if(home)self.homepageURL=home;
    }
    for(id row in state[@"entries"]){
        if(self.historyEntries.count>=500)break;
        if(![row isKindOfClass:NSDictionary.class]||![row[@"url"] isKindOfClass:NSString.class]||
           [row[@"url"] length]>4096||!TDHTTPS(row[@"url"])||![row[@"title"] isKindOfClass:NSString.class]||
           [row[@"title"] length]>256||![row[@"visited"] isKindOfClass:NSNumber.class]||!isfinite([row[@"visited"] doubleValue]))continue;
        [self.historyEntries addObject:row];
    }
}
- (BOOL)saveBrowserPreferences {
    if(!self.historyURL)return NO;
    NSData *data=[NSJSONSerialization dataWithJSONObject:@{@"encryptedDNS":@(self.encryptedDNSMode),@"enabled":@(self.historyEnabled),@"restore":@(self.restoreTabsEnabled),@"searchEngine":TDSearchEngine(self.searchEngineID)[@"id"],@"homepage":(self.homepageURL.absoluteString?:@""),@"entries":self.historyEntries} options:0 error:NULL];
    return data&&data.length<=4194304&&[data writeToURL:self.historyURL options:NSDataWritingAtomic|NSDataWritingFileProtectionComplete error:NULL];
}
- (void)recordVisit:(WKWebView *)web {
    if(!self.historyEnabled||!self.historyURL||self.closed||self.clearingBrowserData||web!=self.web)return;
    NSURLComponents *parts=[NSURLComponents componentsWithURL:web.URL resolvingAgainstBaseURL:NO];
    // Do not persist query/fragment URL parameters or form bodies in history.
    parts.query=nil;parts.fragment=nil;
    NSString *url=parts.URL.absoluteString;
    if(!url.length||url.length>4096||!TDHTTPS(url))return;
    NSString *title=web.title.length?web.title:(parts.host?:@"");
    if(title.length>256)title=[title substringToIndex:256];
    NSTimeInterval now=NSDate.date.timeIntervalSince1970;
    NSArray *old=[self.historyEntries copy];
    NSDictionary *latest=self.historyEntries.firstObject;
    if([latest[@"url"] isEqual:url]&&now-[latest[@"visited"] doubleValue]<2)[self.historyEntries removeObjectAtIndex:0];
    [self.historyEntries insertObject:@{@"url":url,@"title":title,@"visited":@(now)} atIndex:0];
    while(self.historyEntries.count>500)[self.historyEntries removeLastObject];
    if(![self saveBrowserPreferences]){self.historyEntries=[old mutableCopy];[self notice:[self label:@"Không lưu được lịch sử" en:@"Could not save history"]];}
}
- (void)showBrowserSettings {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData||[self activeBrowserModal])return;
    [self.address resignFirstResponder];
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=[self label:@"Cài đặt trình duyệt" en:@"Browser settings"];
    list.view.tintColor=self.view.tintColor;
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger i){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData)return;
        if(i>=page.rows.count)return;
        NSString *action=page.rows[i][@"action"];
        if([action isEqual:@"home"])[o showHomepageFrom:page];
        else if([action isEqual:@"search"])[o showSearchEnginesFrom:page];
        else if([action isEqual:@"secureProxy"])[o toggleSecureProxyFrom:page];
        else if([action isEqual:@"encryptedDNS"])[o showEncryptedDNSFrom:page];
        else if([action isEqual:@"restore"]){
            BOOL old=o.restoreTabsEnabled;o.restoreTabsEnabled=!old;
            if(![o saveBrowserPreferences]){o.restoreTabsEnabled=old;[o notice:[o label:@"Không lưu được cài đặt" en:@"Could not save settings"]];}
            else if(o.restoreTabsEnabled)[o saveTabSession];
            else if(o.tabSessionURL)[NSFileManager.defaultManager removeItemAtURL:o.tabSessionURL error:NULL];
            [o refreshBrowserSettings:page];
        }else if([action isEqual:@"history"])[o showHistoryFrom:page];
        else if([action isEqual:@"data"])[o showDeleteDataFrom:page];
        else if([action isEqual:@"diagnostics"]){TDPackageSelfTest *diagnostics=[[TDPackageSelfTest alloc] initWithStyle:UITableViewStyleInsetGrouped];diagnostics.vi=o.vi;[page.navigationController pushViewController:diagnostics animated:YES];}
    };
    [self refreshBrowserSettings:list];
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    
    [self presentBrowserModal:nav];
}
- (void)refreshBrowserSettings:(TDBrowserList *)list {
    BOOL supported=NO;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*))supported=YES;
#endif
    NSString *proxyStatus=!supported?[self label:@"Cần iOS 17 trở lên" en:@"Requires iOS 17 or later"]:
      self.secureProxyStarting?[self label:@"Đang khởi tạo…" en:@"Starting…"]:
      self.secureProxyEnabled?(self.secureProxy.ready?[self label:@"DNS mã hóa · chỉ trình duyệt" en:@"Encrypted DNS · browser only"]:[self label:@"Mất kết nối · tắt để dùng mạng thường" en:@"Unavailable · turn off for normal network"]):
      [self label:@"DNS mã hóa · không cần VPN" en:@"Encrypted DNS · no VPN"];
    list.rows=@[
      @{@"title":[self label:@"Trang chủ" en:@"Homepage"],@"detail":[self configuredHomeURL].absoluteString,@"action":@"home"},
      @{@"title":[self label:@"Công cụ tìm kiếm" en:@"Search engine"],@"detail":TDSearchEngine(self.searchEngineID)[@"name"],@"action":@"search"},
      @{@"title":[self label:@"Khôi phục tab trước đó" en:@"Restore previous tabs"],@"toggle":@(self.restoreTabsEnabled),@"action":@"restore"},
      @{@"title":[self label:@"Hỗ trợ truy cập website" en:@"Website access assistance"],@"detail":proxyStatus,@"toggle":@(self.secureProxyEnabled||self.secureProxyStarting),@"disabled":@(!supported||self.secureProxyStarting||self.encryptedDNSMode!=0),@"action":@"secureProxy"},
      @{@"title":[self label:@"DNS bảo mật" en:@"Secure DNS"],@"detail":[self encryptedDNSLabel],@"disabled":@(!supported||self.secureProxyEnabled||self.secureProxyStarting),@"action":@"encryptedDNS"},
      @{@"title":[self label:@"Lịch sử truy cập" en:@"Browsing history"],@"detail":[NSString stringWithFormat:@"%lu %@",(unsigned long)self.historyEntries.count,[self label:@"lượt truy cập" en:@"visits"]],@"action":@"history"},
      @{@"title":[self label:@"Dữ liệu website" en:@"Website data"],@"detail":[self label:@"Cache và cookie" en:@"Cache and cookies"],@"action":@"data"},
      @{@"title":[self label:@"Kiểm thử tiện ích" en:@"Package diagnostics"],@"detail":[self label:@"Userscript · GM API · Extension" en:@"Userscript · GM API · Extension"],@"action":@"diagnostics"}
    ];
    list.sectionLengths=@[@5,@2,@1];
    list.sectionTitles=@[[self label:@"Chung" en:@"General"],[self label:@"Dữ liệu" en:@"Data"],[self label:@"Tiện ích" en:@"Tools"]];
    [list.tableView reloadData];
}
- (void)stopSecureProxy {
    self.secureProxyGeneration++;self.secureProxyStarting=NO;self.secureProxyEnabled=NO;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*))self.dataStore.proxyConfigurations=@[];
#endif
    [self.secureProxy stop];self.secureProxy=nil;
}
- (void)toggleSecureProxyFrom:(TDBrowserList *)list {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData||self.secureProxyStarting||self.encryptedDNSMode!=0)return;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*)){
        if(self.secureProxyEnabled){[self stopSecureProxy];[self refreshBrowserSettings:list];return;}
        if(self.running||self.paused||self.scriptInFlight||self.fileReadInFlight||self.packageDownload||self.extensionLoading){
            [self notice:[self label:@"Dừng tác vụ trước khi đổi kết nối" en:@"Stop active tasks before changing connection"]];[self refreshBrowserSettings:list];return;
        }
        // Scope to the account-specific browser data store; Tauri/Telegram are untouched.
        [self cancelSavedHomePreload];[self.tabSync invalidateControlCapture];
        self.secureProxyStarting=YES;NSUInteger token=++self.secureProxyGeneration;
        TDSecureBrowserProxy *proxy=[TDSecureBrowserProxy new];self.secureProxy=proxy;
        [self refreshBrowserSettings:list];
        __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
        [proxy startWithCompletion:^(NSArray *configs,NSString *error){
            TDPrivateBrowser *o=weakSelf;if(!o||o.closed||o.secureProxyGeneration!=token)return;
            o.secureProxyStarting=NO;
            if(!configs.count||error||o.foregroundInactive){
                [o stopSecureProxy];[o refreshBrowserSettings:weakList];
                [o notice:[o label:@"Không khởi tạo được DNS mã hóa" en:@"Could not start encrypted DNS"]];return;
            }
            o.dataStore.proxyConfigurations=configs;
            o.secureProxyEnabled=YES;[o refreshBrowserSettings:weakList];
            [o notice:[o label:@"Đã bật · tải lại trang để thử kết nối" en:@"Enabled · reload page to try connection"]];
        }];
    }
#endif
}
- (BOOL)encryptedDNSSupported {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*))return YES;
#endif
    return NO;
}
- (NSString *)encryptedDNSLabel {
    if(![self encryptedDNSSupported])return [self label:@"Yêu cầu iOS 17 trở lên" en:@"Requires iOS 17 or newer"];
    if(self.encryptedDNSFailed)return [self label:@"Không khởi động được DNS; đã chặn kết nối" en:@"DNS startup failed; connection blocked"];
    if(self.encryptedDNSMode==1)return @"Cloudflare 1.1.1.1 (DoH)";
    if(self.encryptedDNSMode==2)return @"Cloudflare ODoH";
    return [self label:@"Tắt" en:@"Off"];
}
- (BOOL)applyEncryptedDNS {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 170000
    if(@available(iOS 17.0,*)){
        if(!self.encryptedDNSMode){
            self.dataStore.proxyConfigurations=@[];
            td_browser_dns_stop();self.encryptedDNSFailed=NO;return YES;
        }
        uint8_t secret[49]={0};
        uint16_t port=td_browser_dns_start((uint32_t)self.encryptedDNSMode,secret,sizeof(secret));
        if(!port)td_browser_dns_stop();
        NSString *service=[NSString stringWithFormat:@"%u",port?port:1];
        nw_endpoint_t endpoint=nw_endpoint_create_host("127.0.0.1",service.UTF8String);
        nw_proxy_config_t proxy=nw_proxy_config_create_http_connect(endpoint,NULL);
        nw_proxy_config_set_failover_allowed(proxy,false);
        if(port)nw_proxy_config_set_username_and_password(proxy,"teledrive",(const char *)secret);
        self.dataStore.proxyConfigurations=@[proxy];
        self.encryptedDNSFailed=(port==0);
        return port!=0;
    }
#endif
    return self.encryptedDNSMode==0;
}
- (void)showEncryptedDNSFrom:(TDBrowserList *)list {
    if(![self encryptedDNSSupported]||self.secureProxyEnabled||self.secureProxyStarting)return;
    TDBrowserList *picker=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    picker.title=[self label:@"DNS bảo mật" en:@"Secure DNS"];
    NSArray *names=@[[self label:@"Tắt" en:@"Off"],@"Cloudflare 1.1.1.1 (DoH)",@"Cloudflare ODoH"];
    NSArray *details=@[
       [self label:@"Kết nối mặc định của iPhone." en:@"Default iPhone connection."],
       [self label:@"Cloudflare có thể biết IP và tên miền." en:@"Cloudflare may see your IP and domain."],
       [self label:@"Qua relay Numa độc lập; không tự hạ cấp DoH." en:@"Independent Numa relay; no DoH downgrade."]
    ];
    NSMutableArray *rows=[NSMutableArray array];
    for(NSUInteger i=0;i<names.count;i++)[rows addObject:@{@"title":names[i],@"detail":details[i],@"checked":@(i==self.encryptedDNSMode)}];
    picker.rows=rows;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakPicker=picker;__weak TDBrowserList *weakList=list;
    picker.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakPicker;
        if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData||index>2||o.secureProxyEnabled||o.secureProxyStarting)return;
        if(index==o.encryptedDNSMode&&!o.encryptedDNSFailed){[page.navigationController popViewControllerAnimated:YES];return;}
        UIAlertController *confirm=[UIAlertController alertControllerWithTitle:names[index]
           message:[o label:@"Dừng trang đang tải để đổi DNS. Cookie không bị xóa; hãy tải lại trang khi phù hợp. Đây không phải VPN." en:@"Stop current loads to change DNS. Cookies remain; reload pages when appropriate. This is not a VPN."]
           preferredStyle:UIAlertControllerStyleAlert];
        [confirm addAction:[UIAlertAction actionWithTitle:[o label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
        [confirm addAction:[UIAlertAction actionWithTitle:[o label:@"Áp dụng" en:@"Apply"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
            (void)action;TDPrivateBrowser *owner=weakSelf;TDBrowserList *p=weakPicker;
            if(!owner||!p||owner.closed||owner.foregroundInactive||owner.clearingBrowserData||owner.secureProxyEnabled||owner.secureProxyStarting)return;
            if(owner.running||owner.paused||owner.scriptInFlight||owner.fileReadInFlight||owner.packageDownload||owner.extensionLoading){[owner notice:[owner label:@"Dừng tác vụ trước khi đổi kết nối" en:@"Stop active tasks before changing connection"]];return;}
            [owner.tabSync invalidateControlCapture];
            NSUInteger old=owner.encryptedDNSMode;owner.encryptedDNSMode=index;
            if(![owner saveBrowserPreferences]){
                owner.encryptedDNSMode=old;[owner notice:[owner label:@"Không lưu được cài đặt" en:@"Could not save settings"]];return;
            }
            [owner cancelSavedHomePreload];[owner stopRecipe];[owner cancelPageDialog];
            owner.documentEpoch++;owner.scriptRunToken++;owner.scriptInFlight=NO;owner.autoScriptQueue=nil;
            for(WKWebView *tab in owner.tabs)[tab stopLoading];
            BOOL ok=[owner applyEncryptedDNS];
            [owner refreshBrowserSettings:weakList];
            [p.navigationController popViewControllerAnimated:YES];
            if(!ok)[owner notice:[owner label:@"DNS không khởi động được. Không tự chuyển DNS thường." en:@"DNS startup failed. No automatic fallback."]];
        }]];
        [page presentViewController:confirm animated:YES completion:nil];
    };
    [list.navigationController pushViewController:picker animated:YES];
}
- (NSURL *)configuredHomeURL {
    return self.homepageURL?:TDHTTPS(@"https://www.google.com/");
}
- (void)goHome {
    [self navigateAddress:[self configuredHomeURL]];
}
- (BOOL)saveHomepage:(NSURL *)url from:(TDBrowserList *)list {
    if(!url||url.absoluteString.length>2048||self.closed||self.foregroundInactive||self.clearingBrowserData)return NO;
    NSURL *old=self.homepageURL;
    self.homepageURL=url;
    if(![self saveBrowserPreferences]){
        self.homepageURL=old;
        [self notice:[self label:@"Không lưu được trang chủ" en:@"Could not save homepage"]];
        return NO;
    }
    [self refreshBrowserSettings:list];
    return YES;
}
- (void)showHomepageFrom:(TDBrowserList *)list {
    UIAlertController *editor=[UIAlertController alertControllerWithTitle:[self label:@"Trang chủ mặc định" en:@"Default homepage"]
        message:[self label:@"Nhập URL HTTPS để mở khi bấm Home. Không ảnh hưởng công cụ tìm kiếm." en:@"Enter an HTTPS URL to open when tapping Home. Search engine is independent."]
        preferredStyle:UIAlertControllerStyleAlert];
    [editor addTextFieldWithConfigurationHandler:^(UITextField *field){
        field.text=[self configuredHomeURL].absoluteString;
        field.placeholder=@"https://example.com/";
        field.keyboardType=UIKeyboardTypeURL;field.autocapitalizationType=UITextAutocapitalizationTypeNone;
        field.autocorrectionType=UITextAutocorrectionTypeNo;field.clearButtonMode=UITextFieldViewModeWhileEditing;
    }];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;__weak UIAlertController *weakEditor=editor;
    [editor addAction:[UIAlertAction actionWithTitle:[self label:@"Lưu" en:@"Save"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.foregroundInactive)return;
        NSString *raw=[weakEditor.textFields.firstObject.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if(raw.length&&![raw containsString:@"://"]&&[raw rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location==NSNotFound)raw=[@"https://" stringByAppendingString:raw];
        NSURL *url=raw.length<=2048?TDHTTPS(raw?:@""):nil;
        if([o saveHomepage:url from:page])return;
        NSString *message=url?[o label:@"Không lưu được cài đặt." en:@"Could not save settings."]:[o label:@"Vui lòng nhập địa chỉ HTTPS hợp lệ." en:@"Enter a valid HTTPS address."];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
            if(o.closed||o.foregroundInactive||!page.view.window)return;
            UIAlertController *error=[UIAlertController alertControllerWithTitle:message message:nil preferredStyle:UIAlertControllerStyleAlert];
            [error addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];
            [page presentViewController:error animated:YES completion:nil];
        });
    }]];
    [editor addAction:[UIAlertAction actionWithTitle:[self label:@"Đặt lại Google" en:@"Reset to Google"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;[weakSelf saveHomepage:TDHTTPS(@"https://www.google.com/") from:weakList];
    }]];
    [editor addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [list presentViewController:editor animated:YES completion:nil];
}
- (void)showSearchEnginesFrom:(TDBrowserList *)list {
    NSArray *engines=TDSearchEngines();
    TDBrowserList *picker=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    picker.title=[self label:@"Công cụ tìm kiếm" en:@"Search engine"];
    NSMutableArray *rows=[NSMutableArray array];
    NSString *selected=TDSearchEngine(self.searchEngineID)[@"id"];
    for(NSDictionary *engine in engines){
        [rows addObject:@{@"title":engine[@"name"],@"detail":TDHTTPS(engine[@"home"]).host?:@"",
            @"checked":@([selected isEqualToString:engine[@"id"]])}];
    }
    picker.rows=rows;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakPicker=picker;__weak TDBrowserList *weakList=list;
    picker.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakPicker;
        if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData||index>=engines.count)return;
        NSString *old=o.searchEngineID;
        o.searchEngineID=engines[index][@"id"];
        if(![o saveBrowserPreferences]){
            o.searchEngineID=old;
            UIAlertController *alert=[UIAlertController alertControllerWithTitle:[o label:@"Không lưu được cài đặt" en:@"Could not save settings"] message:nil preferredStyle:UIAlertControllerStyleAlert];
            [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];
            [page presentViewController:alert animated:YES completion:nil];
            return;
        }
        [o refreshBrowserSettings:weakList];
        [page.navigationController popViewControllerAnimated:YES];
    };
    [list.navigationController pushViewController:picker animated:YES];
}
- (void)refreshHistory:(TDBrowserList *)history {
    NSMutableArray *rows=[NSMutableArray arrayWithArray:@[
        @{@"title":[self label:@"Lưu lịch sử truy cập" en:@"Save browsing history"],@"toggle":@(self.historyEnabled),@"action":@"save"},
        @{@"title":[self label:@"Xóa lịch sử" en:@"Clear history"],@"destructive":@YES,@"disabled":@(self.historyEntries.count==0),@"action":@"delete"}
    ]];
    NSDateFormatter *formatter=[NSDateFormatter new];formatter.dateStyle=NSDateFormatterMediumStyle;formatter.timeStyle=NSDateFormatterShortStyle;
    for(NSDictionary *entry in self.historyEntries){
        NSString *date=[formatter stringFromDate:[NSDate dateWithTimeIntervalSince1970:[entry[@"visited"] doubleValue]]];
        [rows addObject:@{@"title":entry[@"title"],@"detail":[NSString stringWithFormat:@"%@\n%@",entry[@"url"],date],@"url":entry[@"url"],@"action":@"open"}];
    }
    if(rows.count==2)[rows addObject:@{@"title":[self label:@"Chưa có lịch sử" en:@"No browsing history"],@"disabled":@YES}];
    history.sectionLengths=@[@1,@1,@(rows.count-2)];
    history.sectionTitles=@[@"",@"",[self label:@"Đã truy cập" en:@"Visited"]];
    history.rows=rows;[history.tableView reloadData];
}
- (void)showHistoryFrom:(TDBrowserList *)list {
    TDBrowserList *history=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    history.title=[self label:@"Lịch sử truy cập" en:@"Browsing history"];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakHistory=history;__weak TDBrowserList *weakSettings=list;
    history.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakHistory;
        if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData||index>=page.rows.count)return;
        NSDictionary *row=page.rows[index];NSString *action=row[@"action"];
        if([action isEqual:@"save"]){
            BOOL old=o.historyEnabled;o.historyEnabled=!old;
            if(![o saveBrowserPreferences]){o.historyEnabled=old;[o notice:[o label:@"Không lưu được cài đặt" en:@"Could not save settings"]];}
            [o refreshHistory:page];[o.cyberHome removeFromSuperview];o.cyberHome=nil;[o refreshCyberHome];[o refreshBrowserSettings:weakSettings];return;
        }
        if([action isEqual:@"delete"]){[o showDeleteHistoryFrom:page settings:weakSettings];return;}
        if(![action isEqual:@"open"])return;
        NSURL *url=TDHTTPS(row[@"url"]);if(!url)return;
        [page.navigationController dismissViewControllerAnimated:YES completion:^{
            if(o.closed||!o.regionVisible||o.foregroundInactive||o.clearingBrowserData)return;
            [o hideTabOverview];[o stopForActiveNavigation];[o.web loadRequest:[NSURLRequest requestWithURL:url]];
        }];
    };
    [self refreshHistory:history];[list.navigationController pushViewController:history animated:YES];
}
- (void)showDeleteHistoryFrom:(TDBrowserList *)history settings:(TDBrowserList *)settings {
    UIAlertController *menu=[UIAlertController alertControllerWithTitle:[self label:@"Xóa lịch sử" en:@"Clear history"]
        message:[self label:@"Không xóa cookie hoặc phiên đăng nhập." en:@"Cookies and sign-in sessions are kept."] preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakHistory=history;__weak TDBrowserList *weakSettings=settings;
    NSArray *labels=@[[self label:@"15 phút qua" en:@"Last 15 minutes"],[self label:@"24 giờ qua" en:@"Last 24 hours"],[self label:@"7 ngày qua" en:@"Last 7 days"],[self label:@"Toàn bộ lịch sử" en:@"All history"]];
    NSArray *seconds=@[@900,@86400,@604800,@0];
    for(NSUInteger i=0;i<labels.count;i++){
        [menu addAction:[UIAlertAction actionWithTitle:labels[i] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
            (void)a;TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakHistory;if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData)return;
            NSArray *old=[o.historyEntries copy];NSTimeInterval duration=[seconds[i] doubleValue];
            NSTimeInterval cutoff=NSDate.date.timeIntervalSince1970-duration;
            NSIndexSet *matches=[o.historyEntries indexesOfObjectsPassingTest:^BOOL(NSDictionary *entry,NSUInteger index,BOOL *stop){(void)index;(void)stop;return duration==0||[entry[@"visited"] doubleValue]>=cutoff;}];
            [o.historyEntries removeObjectsAtIndexes:matches];
            if(![o saveBrowserPreferences]){o.historyEntries=[old mutableCopy];[o notice:[o label:@"Không xóa được lịch sử" en:@"Could not delete history"]];}
            [o refreshHistory:page];[o.cyberHome removeFromSuperview];o.cyberHome=nil;[o refreshCyberHome];[o refreshBrowserSettings:weakSettings];
        }]];
    }
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [history presentViewController:menu animated:YES completion:nil];
}
- (void)showDeleteDataFrom:(TDBrowserList *)list {
    UIAlertController *menu=[UIAlertController alertControllerWithTitle:[self label:@"Dữ liệu website" en:@"Website data"]
        message:[self label:@"Chọn dữ liệu cần xóa." en:@"Choose what to delete."] preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Xóa cache (mọi thời điểm)" en:@"Clear cache (all time)"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){(void)a;[weakSelf clearWebsiteData:NO from:weakList];}]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Xóa cookie & dữ liệu web (đăng xuất)" en:@"Clear cookies & site data (sign out)"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;if(!o||!page||o.closed)return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
            if(o.closed||o.foregroundInactive||!page.view.window)return;
            UIAlertController *confirm=[UIAlertController alertControllerWithTitle:[o label:@"Xóa toàn bộ dữ liệu website?" en:@"Delete all website data?"] message:[o label:@"Các tab sẽ đóng và tài khoản website có thể bị đăng xuất. Lịch sử được giữ riêng." en:@"Tabs close and websites may sign out. History is stored separately."] preferredStyle:UIAlertControllerStyleAlert];
            [confirm addAction:[UIAlertAction actionWithTitle:[o label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
            [confirm addAction:[UIAlertAction actionWithTitle:[o label:@"Xóa dữ liệu" en:@"Delete data"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *action){(void)action;[o clearWebsiteData:YES from:page];}]];
            [page presentViewController:confirm animated:YES completion:nil];
        });
    }]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [list presentViewController:menu animated:YES completion:nil];
}
- (void)clearWebsiteData:(BOOL)all from:(TDBrowserList *)list {
    if(self.closed||self.foregroundInactive||self.clearingBrowserData)return;
    [self cancelURLImport];[self cancelFileImport];
    [self cancelSavedHomePreload];
    [self.tabSync reset];[self pauseTabSync];
    self.clearingBrowserData=YES;list.tableView.userInteractionEnabled=NO;
    list.navigationController.modalInPresentation=YES;
    if(!TDClearingProfiles)TDClearingProfiles=[NSMutableSet set];
    NSString *scope=[self.accountScope copy];[TDClearingProfiles addObject:scope];
    list.navigationItem.rightBarButtonItem.enabled=NO;
    self.address.enabled=NO;self.homeButton.enabled=NO;self.toolsButton.enabled=NO;self.recipeButton.enabled=NO;self.settingsButton.enabled=NO;self.tabPicker.enabled=NO;self.syncButton.enabled=NO;self.backButton.enabled=NO;self.forwardButton.enabled=NO;self.reloadButton.enabled=NO;
    WKWebsiteDataStore *store=self.dataStore;
    NSSet *types=all?[WKWebsiteDataStore allWebsiteDataTypes]:[NSSet setWithObjects:WKWebsiteDataTypeDiskCache,WKWebsiteDataTypeMemoryCache,nil];
    if(all){
        [self stopRecipe];[self cancelPageDialog];self.documentEpoch++;self.scriptRunToken++;self.scriptInFlight=NO;self.autoScriptQueue=nil;
        [self hideTabOverview];
        for(WKWebView *tab in self.tabs){tab.navigationDelegate=nil;tab.UIDelegate=nil;[tab stopLoading];[tab removeFromSuperview];}
        [self.tabs removeAllObjects];[self.tabRecipes removeAllObjects];[self.pausedRecipes removeAllObjects];self.executingScriptWeb=nil;self.web=nil;self.address.text=@"";
        [self.restorableURLs removeAllObjects];[self.deferredURLs removeAllObjects];[self.pendingGetURLs removeAllObjects];[self.failedPageURLs removeAllObjects];[self.pageFailures removeAllObjects];[self refreshPageError];[self.tabPreviews removeAllObjects];
        if(self.tabSessionURL)[NSFileManager.defaultManager removeItemAtURL:self.tabSessionURL error:NULL];
    }
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    [store removeDataOfTypes:types modifiedSince:NSDate.distantPast completionHandler:^{
        dispatch_async(dispatch_get_main_queue(),^{
            [TDClearingProfiles removeObject:scope];
            TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;if(!o||o.closed)return;
            o.clearingBrowserData=NO;
            page.navigationController.modalInPresentation=NO;
            o.address.enabled=YES;o.homeButton.enabled=YES;o.toolsButton.enabled=YES;o.recipeButton.enabled=YES;o.settingsButton.enabled=YES;o.tabPicker.enabled=YES;o.syncButton.enabled=YES;o.backButton.enabled=YES;o.forwardButton.enabled=YES;o.reloadButton.enabled=YES;
            page.tableView.userInteractionEnabled=YES;page.navigationItem.rightBarButtonItem.enabled=YES;
            if(all&&!o.tabs.count){
                // Create a blank tab without opening the keyboard or a network page.
                if(!o.foregroundInactive)[o attachTabWithConfiguration:[o newTabConfiguration]];
            }
            [o refreshTabs];[o notice:[o label:@"Đã xóa dữ liệu trình duyệt" en:@"Browser data cleared"]];
        });
    }];
}
- (void)showTools {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||!self.web||[self activeBrowserModal])return;
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=[self label:@"Tiện ích mở rộng" en:@"Extensions and tools"];
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    list.view.tintColor=self.view.tintColor;
    NSMutableArray<NSDictionary *> *rows=[NSMutableArray array];
    NSMutableArray<NSNumber *> *lengths=[NSMutableArray array];
    NSMutableArray<NSString *> *titles=[NSMutableArray array];
    [titles addObject:[self label:@"Tiện ích" en:@"Add-ons"]];[lengths addObject:@1];
    [rows addObject:@{@"title":[self label:@"Quản lý tiện ích" en:@"Manage add-ons"],@"detail":@"Userscript & Extension",@"icon":@"puzzlepiece.extension",@"iconColor":UIColor.systemBlueColor,@"packageRow":@YES,@"action":@"manage"}];
    WKWebView *tab=self.web;NSUInteger epoch=self.documentEpoch;
    BOOL failed=[self.pageFailures objectForKey:tab]!=nil;
    BOOL canStart=!failed&&!self.running&&!self.paused&&!self.scriptInFlight&&!self.extensionLoading&&!tab.loading&&[self selectedRecipe]!=nil;
    BOOL canPause=self.running&&self.waiting&&self.recipeWeb==tab;
    BOOL canResume=!failed&&((self.paused&&self.recipeWeb==tab)||(!self.running&&!self.paused&&!self.scriptInFlight&&!tab.loading&&[self.pausedRecipes objectForKey:tab]!=nil));
    BOOL canStop=(self.recipeWeb==tab&&(self.running||self.paused))||[self.pausedRecipes objectForKey:tab]!=nil;
    BOOL canStopScript=self.scriptInFlight&&self.executingScriptWeb==tab;
    NSUInteger before=rows.count;
    if(canStart)[rows addObject:@{@"title":[self label:@"Chạy Auto" en:@"Run Auto"],@"icon":@"play.circle",@"iconColor":UIColor.systemGreenColor,@"packageRow":@YES,@"action":@"run"}];
    if(canPause)[rows addObject:@{@"title":[self label:@"Tạm dừng" en:@"Pause"],@"icon":@"pause.circle",@"iconColor":UIColor.systemOrangeColor,@"packageRow":@YES,@"action":@"pause"}];
    if(canResume)[rows addObject:@{@"title":[self label:@"Tiếp tục" en:@"Resume"],@"icon":@"play.circle",@"iconColor":UIColor.systemGreenColor,@"packageRow":@YES,@"action":@"resume"}];
    if(canStop)[rows addObject:@{@"title":[self label:@"Dừng tác vụ" en:@"Stop task"],@"icon":@"stop.circle",@"iconColor":UIColor.systemRedColor,@"destructive":@YES,@"packageRow":@YES,@"action":@"stop"}];
    if(canStopScript)[rows addObject:@{@"title":[self label:@"Dừng JavaScript" en:@"Stop JavaScript"],@"icon":@"stop.circle",@"iconColor":UIColor.systemRedColor,@"destructive":@YES,@"packageRow":@YES,@"action":@"stopScript"}];
    if(rows.count>before){[titles addObject:[self label:@"Tác vụ" en:@"Tasks"]];[lengths addObject:@(rows.count-before)];}
    NSString *failedAddress=[self.pageFailures objectForKey:tab][@"url"];
    NSString *address=failedAddress.length?failedAddress:tab.URL.absoluteString;
    if(address.length){
        [titles addObject:[self label:@"Trang web" en:@"Web page"]];[lengths addObject:@1];
        [rows addObject:@{@"title":[self label:@"Sao chép địa chỉ" en:@"Copy page address"],@"icon":@"doc.on.doc",@"packageRow":@YES,@"action":@"copy"}];
    }
    list.rows=rows;list.sectionLengths=lengths;list.sectionTitles=titles;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;__weak WKWebView *weakTab=tab;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.foregroundInactive||o.web!=weakTab||o.documentEpoch!=epoch||index>=page.rows.count)return;
        NSString *action=page.rows[index][@"action"];
        [page.navigationController dismissViewControllerAnimated:YES completion:^{
            if(o.closed||o.foregroundInactive||!o.regionVisible||o.clearingBrowserData||o.web!=weakTab||o.documentEpoch!=epoch||[o activeBrowserModal])return;
            if([action isEqual:@"manage"])[o showExtensionManager];
            else if([action isEqual:@"run"])[o startRecipe];
            else if([action isEqual:@"pause"]&&o.recipeWeb==weakTab)[o pauseRecipe];
            else if([action isEqual:@"resume"])[o resumeTabRecipe];
            else if([action isEqual:@"stop"])[o discardTabRecipe];
            else if([action isEqual:@"stopScript"]&&o.scriptInFlight&&o.executingScriptWeb==weakTab)[o stopScriptExecution];
            else if([action isEqual:@"copy"]&&address.length)UIPasteboard.generalPasteboard.string=address;
        }];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];
}
- (void)notice:(NSString *)message {
    if(self.closed||self.foregroundInactive||!self.regionVisible||!message.length)return;
    if(!self.noticeQueue)self.noticeQueue=[NSMutableArray array];
    NSDictionary *entry=@{@"message":[message copy],@"epoch":@(self.documentEpoch)};
    if([self.noticeQueue.lastObject isEqual:entry]||[self.noticeAlert.message isEqual:message])return;
    if(self.noticeQueue.count>=12)[self.noticeQueue removeObjectAtIndex:0];
    [self.noticeQueue addObject:entry];[self scheduleNotices];
}
- (void)scheduleNotices {
    if(self.noticeScheduled||!self.noticeQueue.count||self.closed)return;
    self.noticeScheduled=YES;__weak typeof(self) weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,300*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        TDPrivateBrowser *o=weakSelf;if(!o)return;o.noticeScheduled=NO;[o drainNotices];
    });
}
- (void)drainNotices {
    if(self.closed||self.foregroundInactive||!self.regionVisible||!self.embeddedHost){[self.noticeQueue removeAllObjects];return;}
    while(self.noticeQueue.count&&[self.noticeQueue.firstObject[@"epoch"] unsignedIntegerValue]!=self.documentEpoch)[self.noticeQueue removeObjectAtIndex:0];
    if(!self.noticeQueue.count)return;
    // Do not stack alerts or interrupt system pickers/progress. Present over a stable
    // app-owned settings/editor navigation controller if one is already open.
    UIViewController *presenter=self.embeddedHost;
    while(presenter.presentedViewController&&!presenter.presentedViewController.isBeingDismissed)presenter=presenter.presentedViewController;
    if(presenter.isBeingPresented||presenter.isBeingDismissed||presenter.presentedViewController||
       [presenter isKindOfClass:UIAlertController.class]||[presenter isKindOfClass:UIDocumentPickerViewController.class]||
       self.importPicker||self.packageProgress||self.fileReadProgress||!presenter.view.window||
       UIApplication.sharedApplication.applicationState!=UIApplicationStateActive){[self scheduleNotices];return;}
    NSDictionary *entry=self.noticeQueue.firstObject;[self.noticeQueue removeObjectAtIndex:0];
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:[self label:@"Thông báo" en:@"Notice"] message:entry[@"message"] preferredStyle:UIAlertControllerStyleAlert];
    self.noticeAlert=alert;__weak typeof(self) weakSelf=self;
    [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){(void)action;TDPrivateBrowser *o=weakSelf;o.noticeAlert=nil;[o scheduleNotices];}]];
    if(presenter==self.embeddedHost)[self presentBrowserModal:alert];
    else [presenter presentViewController:alert animated:YES completion:nil];
}
- (void)showSubmenu:(TDMenu *)menu {
    if(self.closed||self.foregroundInactive||!self.regionVisible||self.clearingBrowserData||[self activeBrowserModal])return;
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=menu.title;list.view.tintColor=self.view.tintColor;
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    NSMutableArray *rows=[NSMutableArray array],*titles=[NSMutableArray array],*lengths=[NSMutableArray array];
    if(menu.message.length){
        [titles addObject:[self label:@"Thông tin" en:@"Information"]];[lengths addObject:@1];
        [rows addObject:@{@"title":menu.title,@"detail":menu.message,@"icon":@"info.circle",@"packageRow":@YES,@"disabled":@YES}];
    }
    for(NSNumber *group in @[@NO,@YES]){
        BOOL destructive=group.boolValue;NSUInteger before=rows.count;
        for(TDMenuAction *action in menu.actions){
            if(action.style==UIAlertActionStyleCancel||(action.style==UIAlertActionStyleDestructive)!=destructive)continue;
            [rows addObject:@{@"title":action.title,@"icon":action.icon?:@"circle",@"packageRow":@YES,@"destructive":@(destructive),@"iconColor":destructive?UIColor.systemRedColor:self.view.tintColor,@"disabled":@(!action.enabled),@"menuAction":action}];
        }
        if(rows.count>before){[titles addObject:destructive?[self label:@"Dữ liệu và gỡ bỏ" en:@"Data and removal"]:[self label:@"Thao tác" en:@"Actions"]];[lengths addObject:@(rows.count-before)];}
    }
    list.rows=rows;list.sectionTitles=titles;list.sectionLengths=lengths;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;__weak WKWebView *tab=self.web;
    NSUInteger epoch=self.documentEpoch;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.foregroundInactive||o.web!=tab||o.documentEpoch!=epoch||index>=page.rows.count)return;
        TDMenuAction *action=page.rows[index][@"menuAction"];
        if(!action||!action.enabled||!action.handler)return;
        [page.navigationController dismissViewControllerAnimated:YES completion:^{
            TDPrivateBrowser *owner=weakSelf;
            if(!owner||owner.closed||owner.foregroundInactive||!owner.regionVisible||owner.clearingBrowserData||owner.web!=tab||owner.documentEpoch!=epoch||[owner activeBrowserModal])return;
            if(action.style!=UIAlertActionStyleDestructive){action.handler(action);return;}
            UIAlertController *confirm=[UIAlertController alertControllerWithTitle:action.title message:[owner label:@"Bạn có chắc muốn thực hiện thao tác này?" en:@"Are you sure you want to continue?"] preferredStyle:UIAlertControllerStyleAlert];
            [confirm addAction:[UIAlertAction actionWithTitle:[owner label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
            [confirm addAction:[UIAlertAction actionWithTitle:[owner label:@"Xác nhận" en:@"Confirm"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *unused){
                (void)unused;TDPrivateBrowser *current=weakSelf;
                if(current&&!current.closed&&current.regionVisible&&!current.foregroundInactive&&!current.clearingBrowserData&&current.web==tab&&current.documentEpoch==epoch)action.handler(action);
            }]];
            [owner presentBrowserModal:confirm];
        }];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];
}
- (void)afterSheet:(void(^)(void))action {
    __weak typeof(self) weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        TDPrivateBrowser *owner=weakSelf;
        if(owner&&!owner.closed&&owner.regionVisible&&!owner.foregroundInactive&&!owner.clearingBrowserData&&![owner activeBrowserModal])action();
    });
}
// Metadata grammar adapted from BrownBear/ScriptEngine/ScriptMetadataParser.swift
// MIT License, Copyright (c) 2026 BrownBear contributors. See THIRD_PARTY/BrownBear-LICENSE.txt.
// Metadata is descriptive only; the exact origin is approved independently.
static NSDictionary *TDMetadata(NSString *source) {
    NSRegularExpression *block=[NSRegularExpression regularExpressionWithPattern:@"(?s)//[ \\t]*==UserScript==[ \\t]*\\r?\\n(.*?)\\r?\\n[ \\t]*//[ \\t]*==/UserScript==" options:0 error:NULL];
    NSTextCheckingResult *match=[block firstMatchInString:source options:0 range:NSMakeRange(0,source.length)];
    if(!match)return @{};
    NSString *header=[source substringWithRange:[match rangeAtIndex:1]];
    NSRegularExpression *line=[NSRegularExpression regularExpressionWithPattern:@"(?m)^[ \\t]*//[ \\t]*@([\\w:-]+)[ \\t]*(.*?)[ \\t]*$" options:0 error:NULL];
    NSMutableDictionary *result=[NSMutableDictionary dictionary];
    NSSet *single=[NSSet setWithArray:@[@"name",@"version",@"namespace",@"description",@"run-at",@"teledrive-pause",@"updateurl",@"downloadurl",@"homepageurl"]];
    NSSet *multi=[NSSet setWithArray:@[@"match",@"include",@"exclude",@"exclude-match",@"grant",@"connect",@"require",@"resource"]];
    for(NSTextCheckingResult *m in [line matchesInString:header options:0 range:NSMakeRange(0,header.length)]){
        NSString *key=[header substringWithRange:[m rangeAtIndex:1]].lowercaseString;
        NSString *value=[[header substringWithRange:[m rangeAtIndex:2]] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if([single containsObject:key])result[key]=value;
        else if([multi containsObject:key]){
            if(!value.length){result[@"metadataOverflow"]=@YES;continue;}
            NSMutableArray *values=result[key]?:[NSMutableArray array];
            if(values.count<50)[values addObject:value];else result[@"metadataOverflow"]=@YES;result[key]=values;
        }
    }
    return result;
}
// Metadata only narrows the independently approved HTTPS origin.
// Supported subset: WebExtension-style match patterns and literal glob includes/excludes.
// Regex includes, malformed patterns and truncated metadata fail closed.
static BOOL TDValidRule(NSString *rule, BOOL matchRule) {
    if(![rule isKindOfClass:NSString.class]||!rule.length||rule.length>2048||
       [rule rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound)return NO;
    if(!matchRule)return ![rule hasPrefix:@"/"]&&![rule containsString:@"\\"]&&![rule containsString:@" "];
    if([rule isEqual:@"<all_urls>"])return YES;
    NSRange sep=[rule rangeOfString:@"://"];
    if(sep.location==NSNotFound)return NO;
    NSString *scheme=[rule substringToIndex:sep.location];
    if(![@[@"https",@"http",@"*"] containsObject:scheme])return NO;
    NSString *rest=[rule substringFromIndex:NSMaxRange(sep)];
    NSRange slash=[rest rangeOfString:@"/"];
    if(slash.location==NSNotFound)return NO;
    NSString *host=[rest substringToIndex:slash.location];
    if([host isEqual:@"*"])return YES;
    if([host hasPrefix:@"*."])host=[host substringFromIndex:2];
    NSRegularExpression *hostRule=[NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$" options:0 error:NULL];
    return host.length&&![host hasPrefix:@"."]&&![host hasSuffix:@"."]&&![host containsString:@".."]&&
        [hostRule numberOfMatchesInString:host options:0 range:NSMakeRange(0,host.length)]==1;
}
static BOOL TDGlobMatches(NSString *pattern, NSString *value) {
    // Linear-space wildcard matching with bounded input; no user-supplied regex.
    if(value.length>8192)return NO;
    NSUInteger p=0,v=0,star=NSNotFound,retry=0;
    while(v<value.length){
        if(p<pattern.length&&[pattern characterAtIndex:p]=='*'){star=p++;retry=v;continue;}
        if(p<pattern.length&&[pattern characterAtIndex:p]==[value characterAtIndex:v]){p++;v++;continue;}
        if(star!=NSNotFound){p=star+1;v=++retry;continue;}
        return NO;
    }
    while(p<pattern.length&&[pattern characterAtIndex:p]=='*')p++;
    return p==pattern.length;
}
static BOOL TDMetadataRulesValid(NSDictionary *meta) {
    if([meta[@"metadataOverflow"] boolValue])return NO;
    for(NSString *key in @[@"match",@"exclude-match",@"include",@"exclude"])
        for(NSString *rule in meta[key]?:@[])
            if(!TDValidRule(rule,[key isEqual:@"match"]||[key isEqual:@"exclude-match"]))return NO;
    return YES;
}
static BOOL TDMatchRule(NSString *rule, NSURL *url) {
    if([rule isEqual:@"<all_urls>"])return YES;
    NSRange sep=[rule rangeOfString:@"://"];
    NSString *scheme=[rule substringToIndex:sep.location];
    if(![scheme isEqual:@"*"]&&![scheme isEqual:url.scheme.lowercaseString])return NO;
    NSString *rest=[rule substringFromIndex:NSMaxRange(sep)];
    NSRange slash=[rest rangeOfString:@"/"];
    NSString *host=[[rest substringToIndex:slash.location] lowercaseString];
    NSString *actual=url.host.lowercaseString;
    if([host containsString:@":"]){
        NSRange colon=[host rangeOfString:@":" options:NSBackwardsSearch];
        NSString *port=[host substringFromIndex:colon.location+1];
        if(port.integerValue!=(url.port?:@443).integerValue)return NO;
        host=[host substringToIndex:colon.location];
    }
    BOOL hostOK=[host isEqual:@"*"]||[host isEqual:actual];
    if([host hasPrefix:@"*."]){
        NSString *suffix=[host substringFromIndex:2];
        hostOK=[actual isEqual:suffix]||[actual hasSuffix:[@"." stringByAppendingString:suffix]];
    }
    if(!hostOK)return NO;
    NSURLComponents *parts=[NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSString *path=parts.percentEncodedPath.length?parts.percentEncodedPath:@"/";
    if(parts.percentEncodedQuery!=nil)path=[path stringByAppendingFormat:@"?%@",parts.percentEncodedQuery];
    return TDGlobMatches([rest substringFromIndex:slash.location],path);
}
static BOOL TDRecordAllowsURL(NSDictionary *record, NSURL *url) {
    if(!url||![record[@"origin"] isEqual:TDOrigin(url)]||url.absoluteString.length>8192)return NO;
    NSDictionary *meta=TDMetadata(record[@"source"]);
    if(!TDMetadataRulesValid(meta))return NO;
    BOOL positive=[meta[@"match"] count]||[meta[@"include"] count];
    BOOL allowed=!positive;
    for(NSString *rule in meta[@"match"]?:@[])if(TDMatchRule(rule,url))allowed=YES;
    for(NSString *rule in meta[@"include"]?:@[])if(TDGlobMatches(rule,url.absoluteString))allowed=YES;
    if(!allowed)return NO;
    for(NSString *rule in meta[@"exclude-match"]?:@[])if(TDMatchRule(rule,url))return NO;
    for(NSString *rule in meta[@"exclude"]?:@[])if(TDGlobMatches(rule,url.absoluteString))return NO;
    return YES;
}
static BOOL TDRunRuleSelfTest(void) {
    NSString *source=@"// ==UserScript==\n// @match https://*.example.com/docs/*\n// @include https://example.com/special/*\n// @exclude-match https://example.com/docs/private/*\n// @exclude *secret*\n// ==/UserScript==\n";
    NSDictionary *record=@{@"origin":@"https://example.com:443",@"source":source};
    NSArray *fixtures=@[
        @[@"https://example.com/docs/index",@YES],@[@"https://example.com/special/a",@YES],
        @[@"https://example.com/docs/private/a",@NO],@[@"https://example.com/docs/x?secret=1",@NO],
        @[@"https://example.com/else",@NO],@[@"https://sub.example.com/docs/index",@NO],
        @[@"https://example.com:8443/docs/index",@NO],@[@"http://example.com/docs/index",@NO]
    ];
    for(NSArray *entry in fixtures)if(TDRecordAllowsURL(record,[NSURL URLWithString:entry[0]])!=[entry[1] boolValue])return NO;
    NSString *regex=@"// ==UserScript==\n// @include /^https://example.com/\n// ==/UserScript==\n";
    return !TDRecordAllowsURL(@{@"origin":record[@"origin"],@"source":regex},[NSURL URLWithString:@"https://example.com/"]);
}
static NSURL *TDVersionCheckURL(NSDictionary *meta) {
    NSString *raw=[meta[@"updateurl"] length]?meta[@"updateurl"]:meta[@"downloadurl"];
    NSURL *url=raw.length<=4096?TDHTTPS(raw?:@""):nil;
    return url&&!url.fragment?url:nil;
}
// Compare only bounded dotted numeric versions. Other formats remain informational.
static NSNumber *TDVersionOrder(NSString *current, NSString *remote) {
    NSRegularExpression *regex=[NSRegularExpression regularExpressionWithPattern:@"^[0-9]{1,9}(\\.[0-9]{1,9}){0,7}$" options:0 error:NULL];
    if(!current.length||!remote.length||current.length>79||remote.length>79||
       ![regex numberOfMatchesInString:current options:0 range:NSMakeRange(0,current.length)]||
       ![regex numberOfMatchesInString:remote options:0 range:NSMakeRange(0,remote.length)])return nil;
    NSArray *a=[current componentsSeparatedByString:@"."],*b=[remote componentsSeparatedByString:@"."];
    for(NSUInteger i=0;i<MAX(a.count,b.count);i++){
        NSInteger x=i<a.count?[a[i] integerValue]:0,y=i<b.count?[b[i] integerValue]:0;
        if(y!=x)return @(y>x?1:-1);
    }
    return @0;
}
// Keep diagnostics and execution on the same grant allowlist.
static NSSet<NSString *> *TDSupportedScriptGrants(void) {
    NSSet *supported=[NSSet setWithArray:@[@"none",@"GM_getValue",@"GM_setValue",@"GM_deleteValue",@"GM_listValues",@"GM_log",@"GM_info",
        @"GM.getValue",@"GM.setValue",@"GM.deleteValue",@"GM.listValues",@"GM.log",@"GM.info",
        @"GM_getValues",@"GM_setValues",@"GM_deleteValues",@"GM_addStyle",
        @"GM.getValues",@"GM.setValues",@"GM.deleteValues",@"GM.addStyle",@"GM_xmlhttpRequest",@"GM.xmlHttpRequest",
        @"GM_addValueChangeListener",@"GM_removeValueChangeListener",@"GM.addValueChangeListener",@"GM.removeValueChangeListener"]];
    return supported;
}
static NSArray<NSString *> *TDUnsupportedScriptGrants(NSDictionary *meta) {
    NSMutableArray *unsupported=[NSMutableArray array];
    for(NSString *grant in meta[@"grant"]?:@[])if(![TDSupportedScriptGrants() containsObject:grant])[unsupported addObject:grant];
    return unsupported;
}
static BOOL TDHasNetworkGrant(NSDictionary *meta) {
    return [meta[@"grant"] containsObject:@"GM_xmlhttpRequest"]||[meta[@"grant"] containsObject:@"GM.xmlHttpRequest"];
}
// Persist only tab URLs, not page bodies, form submissions or exported cookies.
- (void)restoreTabSession {
    NSURL *root=[NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:NULL];
    NSURL *dir=[root URLByAppendingPathComponent:@"TeleDriveBrowserSessions" isDirectory:YES];
    NSDictionary *state=nil;
    if(dir&&[NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES
         attributes:@{NSFileProtectionKey:NSFileProtectionComplete} error:NULL]){
        [dir setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:NULL];
        self.tabSessionURL=[dir URLByAppendingPathComponent:[self.accountScope stringByAppendingString:@".json"]];
        if([NSFileManager.defaultManager fileExistsAtPath:self.tabSessionURL.path]){
            NSNumber *size=nil;
            if([self.tabSessionURL getResourceValue:&size forKey:NSURLFileSizeKey error:NULL]&&size.unsignedLongLongValue<=131072){
                NSData *data=[NSData dataWithContentsOfURL:self.tabSessionURL options:0 error:NULL];
                id object=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
                if([object isKindOfClass:NSDictionary.class])state=object;
            }
            // Never overwrite an unreadable protected file.
            if(!state)self.tabSessionURL=nil;
        }
    }
    NSArray *rows=[state[@"tabs"] isKindOfClass:NSArray.class]?state[@"tabs"]:nil;
    if(!self.restoreTabsEnabled||!rows.count||rows.count>TDMaxTabs){[self createTab:self.homepageURL];return;}
    NSArray *assigned=[state[@"recipes"] isKindOfClass:NSArray.class]?state[@"recipes"]:@[];
    self.restoringTabs=YES;
    for(id row in rows){
        WKWebView *tab=[self attachTabWithConfiguration:[self newTabConfiguration]];
        if(!tab)break;
        NSURL *url=[row isKindOfClass:NSString.class]&&[row length]<=8192?TDHTTPS(row):nil;
        if(url){[self.restorableURLs setObject:url forKey:tab];[self.deferredURLs setObject:url forKey:tab];}
        NSUInteger i=self.tabs.count-1;if(i<assigned.count&&[assigned[i] isKindOfClass:NSString.class]&&[self recipeForID:assigned[i]])[self.tabRecipes setObject:assigned[i] forKey:tab];
    }
    self.restoringTabs=NO;
    if(!self.tabs.count){[self createTab:self.homepageURL];return;}
    NSUInteger selected=[state[@"selected"] isKindOfClass:NSNumber.class]?[state[@"selected"] unsignedIntegerValue]:0;
    [self showTab:self.tabs[MIN(selected,self.tabs.count-1)]];
}
- (void)saveTabSession {
    if(!self.restoreTabsEnabled||self.restoringTabs||self.closed||self.clearingBrowserData||!self.tabSessionURL||!self.tabs.count||!self.web)return;
    NSUInteger selected=[self.tabs indexOfObjectIdenticalTo:self.web];
    if(selected==NSNotFound)return;
    NSMutableArray *rows=[NSMutableArray arrayWithCapacity:self.tabs.count];
    NSMutableArray *assigned=[NSMutableArray arrayWithCapacity:self.tabs.count];
    for(WKWebView *tab in self.tabs){
        NSURL *url=[self.restorableURLs objectForKey:tab];
        NSString *raw=url.absoluteString;
        [rows addObject:raw.length&&raw.length<=8192?(id)raw:NSNull.null];
        [assigned addObject:[self.tabRecipes objectForKey:tab]?: (id)NSNull.null];
    }
    NSData *data=[NSJSONSerialization dataWithJSONObject:@{@"tabs":rows,@"selected":@(selected),@"recipes":assigned} options:0 error:NULL];
    if(data&&data.length<=131072){
        NSData *existing=[NSData dataWithContentsOfURL:self.tabSessionURL options:0 error:NULL];
        if(![data isEqualToData:existing])[data writeToURL:self.tabSessionURL options:NSDataWritingAtomic|NSDataWritingFileProtectionComplete error:NULL];
    }
}
- (void)loadLibrary {
    self.scriptLibrary=[NSMutableArray array];self.extensionLibrary=[NSMutableArray array];self.recipeLibrary=[NSMutableArray array];
    NSURL *root=[NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:NULL];
    if(!root||self.accountScope.length!=64)return;
    NSURL *dir=[root URLByAppendingPathComponent:@"TeleDriveBrowserLibrary" isDirectory:YES];
    if(![NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:@{NSFileProtectionKey:NSFileProtectionComplete} error:NULL])return;
    [dir setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:NULL];
    self.libraryURL=[dir URLByAppendingPathComponent:[self.accountScope stringByAppendingString:@".json"]];
    if(![NSFileManager.defaultManager fileExistsAtPath:self.libraryURL.path])return;
    NSNumber *size=nil;
    if(![self.libraryURL getResourceValue:&size forKey:NSURLFileSizeKey error:NULL]||size.unsignedLongLongValue>12*1024*1024){
        self.libraryURL=nil;return;
    }
    NSData *data=[NSData dataWithContentsOfURL:self.libraryURL options:NSDataReadingMappedIfSafe error:NULL];
    id object=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
    if(![object isKindOfClass:NSDictionary.class]||![object[@"scripts"] isKindOfClass:NSArray.class]||![object[@"extensions"] isKindOfClass:NSArray.class]){
        // Never replace unreadable/corrupt protected storage with an empty library.
        self.libraryURL=nil;return;
    }
    if([object[@"recipes"] isKindOfClass:NSArray.class])for(id row in object[@"recipes"]){
        if(self.recipeLibrary.count>=50)break;
        if(![row isKindOfClass:NSDictionary.class]||![row[@"id"] isKindOfClass:NSString.class]||![[NSUUID alloc] initWithUUIDString:row[@"id"]]||
           ![row[@"name"] isKindOfClass:NSString.class]||![row[@"name"] length]||[row[@"name"] length]>80||
           ![row[@"origin"] isKindOfClass:NSString.class]||![TDOrigin(TDHTTPS(row[@"origin"])) isEqual:row[@"origin"]]||!TDValidRecipe(row[@"steps"]))continue;
        [self.recipeLibrary addObject:row];
    }
    NSMutableSet *seenIDs=[NSMutableSet set];
    for(NSString *key in @[@"scripts",@"extensions"]){
        id rows=object[key];if(![rows isKindOfClass:NSArray.class])continue;
        NSMutableArray *out=[key isEqualToString:@"scripts"]?self.scriptLibrary:self.extensionLibrary;
        for(id row in rows){
            if(out.count>=12){self.libraryURL=nil;break;}
            if(![row isKindOfClass:NSDictionary.class]||![row[@"id"] isKindOfClass:NSString.class]||
                ![[NSUUID alloc] initWithUUIDString:row[@"id"]]||[seenIDs containsObject:row[@"id"]]||
                ![row[@"name"] isKindOfClass:NSString.class]||![row[@"name"] length]||[row[@"name"] length]>80||
                ![row[@"origin"] isKindOfClass:NSString.class]||![TDOrigin(TDHTTPS(row[@"origin"])) isEqual:row[@"origin"]]||
                ![row[@"enabled"] isKindOfClass:NSNumber.class]){self.libraryURL=nil;continue;}
            BOOL valid=YES;
            if([key isEqualToString:@"scripts"]){
                valid=[row[@"source"] isKindOfClass:NSString.class]&&[row[@"source"] length]>0&&[row[@"source"] lengthOfBytesUsingEncoding:NSUTF8StringEncoding]<=262144&&
                      (!row[@"automatic"]||[row[@"automatic"] isKindOfClass:NSNumber.class])&&
                      (!row[@"manualOnly"]||[row[@"manualOnly"] isKindOfClass:NSNumber.class])&&
                      (!row[@"automaticEligible"]||[row[@"automaticEligible"] isKindOfClass:NSNumber.class])&&
                      (!row[@"extensionManifest"]||[row[@"extensionManifest"] isKindOfClass:NSDictionary.class]);
            }else{
                id styles=row[@"styles"];
                valid=[row[@"manifest"] isKindOfClass:NSDictionary.class]&&[styles isKindOfClass:NSDictionary.class]&&[styles count]>=1&&[styles count]<=5;
                if(valid)for(id file in styles)if(![file isKindOfClass:NSString.class]||![styles[file] isKindOfClass:NSString.class]||[styles[file] length]>90000){valid=NO;break;}
            }
            // Never overwrite an existing library after rejecting a damaged entry.
            if(!valid){self.libraryURL=nil;continue;}
            [seenIDs addObject:row[@"id"]];[out addObject:row];
        }
    }
}
- (BOOL)saveLibrary {
    if(!self.libraryURL)return NO;
    NSData *data=[NSJSONSerialization dataWithJSONObject:@{@"scripts":self.scriptLibrary,@"extensions":self.extensionLibrary,@"recipes":self.recipeLibrary} options:0 error:NULL];
    return data&&data.length<=12*1024*1024&&[data writeToURL:self.libraryURL options:NSDataWritingAtomic|NSDataWritingFileProtectionComplete error:NULL];
}
- (void)setCooperativeScriptPaused:(BOOL)paused {
    WKWebView *tab=self.executingScriptWeb;
    if(!self.scriptInFlight||!self.executingScriptCooperative||self.scriptPauseChanging||self.closed||self.foregroundInactive||!self.regionVisible||tab!=self.web||!self.executingScriptID.length)return;
    NSUInteger token=self.scriptRunToken;self.scriptPauseChanging=YES;self.scriptPauseRevision++;
    NSString *world=[@"TeleDriveScript-" stringByAppendingString:self.executingScriptID];
    __weak typeof(self) weakSelf=self;
    [tab callAsyncJavaScript:@"const c=globalThis.__tdExecutionControl;return !!c&&c.token===runToken&&c.control.setPaused(paused);" arguments:@{@"runToken":[NSString stringWithFormat:@"%lu",(unsigned long)token],@"paused":@(paused)} inFrame:nil inContentWorld:[WKContentWorld worldWithName:world] completionHandler:^(id value,NSError *error){
        TDPrivateBrowser *o=weakSelf;if(!o||o.scriptRunToken!=token||!o.scriptInFlight)return;
        o.scriptPauseChanging=NO;
        if(!error&&[value isKindOfClass:NSNumber.class]&&[value boolValue]){
            o.scriptPauseRequested=paused;o.scriptCheckpointPaused=NO;
            [o notice:paused?[o label:@"Yêu cầu tạm dừng tại checkpoint tiếp theo" en:@"Pause requested at next checkpoint"]:[o label:@"Đã yêu cầu tiếp tục" en:@"Resume requested"]];
        }else [o notice:[o label:@"Không đổi được trạng thái script" en:@"Could not change script state"]];
        [o pollScriptCheckpoint];
    }];
}
- (void)pollScriptCheckpoint {
    WKWebView *tab=self.executingScriptWeb;
    if(!self.scriptInFlight||!self.executingScriptCooperative||!self.scriptPauseRequested||self.scriptPauseChanging||self.scriptCheckpointPolling||self.closed||self.foregroundInactive||tab!=self.web)return;
    NSUInteger token=self.scriptRunToken,revision=self.scriptPauseRevision;self.scriptCheckpointPolling=YES;
    NSString *world=[@"TeleDriveScript-" stringByAppendingString:self.executingScriptID];
    __weak typeof(self) weakSelf=self;
    [tab callAsyncJavaScript:@"const c=globalThis.__tdExecutionControl;return c&&c.token===runToken?c.control.state():null;" arguments:@{@"runToken":[NSString stringWithFormat:@"%lu",(unsigned long)token]} inFrame:nil inContentWorld:[WKContentWorld worldWithName:world] completionHandler:^(id value,NSError *error){
        TDPrivateBrowser *o=weakSelf;if(!o||o.scriptRunToken!=token||!o.scriptInFlight)return;
        o.scriptCheckpointPolling=NO;
        if(o.scriptPauseRevision!=revision||!o.scriptPauseRequested)return;
        if(!error&&[value isKindOfClass:NSString.class]){
            BOOL confirmed=[value isEqual:@"paused"];
            if(confirmed&&!o.scriptCheckpointPaused)[o notice:[o label:@"Đã tạm dừng tại checkpoint" en:@"Paused at checkpoint"]];
            o.scriptCheckpointPaused=confirmed;
        }
    }];
}
- (void)stopScriptExecution {
    if(self.closed||!self.scriptInFlight)return;
    WKWebView *tab=self.executingScriptWeb;
    self.autoScriptQueue=nil;self.scriptRunToken++;self.scriptInFlight=NO;self.executingScriptWeb=nil;self.executingScriptID=nil;self.executingScriptCooperative=NO;self.scriptPauseRequested=NO;self.scriptPauseChanging=NO;self.scriptCheckpointPaused=NO;self.scriptCheckpointPolling=NO;
    if(tab&&[self.tabs containsObject:tab]){
        // Do not resubmit a form or repeat an unknown navigation when stopping JS.
        NSURL *safeURL=[self.restorableURLs objectForKey:tab];
        if(safeURL&&[safeURL isEqual:tab.URL]&&![self.pendingGetURLs objectForKey:tab]&&!tab.loading){
            [self.suppressAutomaticOnce addObject:tab];[tab stopLoading];[tab loadRequest:[NSURLRequest requestWithURL:safeURL]];
            [self notice:[self label:@"Đã yêu cầu dừng script và tải lại tab" en:@"Script stop requested; tab reloading"]];return;
        }
        if(self.tabs.count>1){[self closeSpecificTab:tab];[self notice:[self label:@"Đã đóng tab chạy script" en:@"Script tab closed"]];return;}
        // Keep one tab available, but never replay a potentially state-changing request.
        WKWebView *replacement=[self attachTabWithConfiguration:[self newTabConfiguration]];
        if(replacement){[self closeSpecificTab:tab];[self notice:[self label:@"Đã thay tab chạy script bằng tab trống" en:@"Script tab replaced with a blank tab"]];return;}
        [tab stopLoading];
    }
    [self notice:[self label:@"Đã hủy theo dõi script; nếu trang còn chạy hãy đóng tab." en:@"Script tracking canceled; close the tab if execution continues."]];
}
- (void)showExtensionManager {
    if(self.closed||self.foregroundInactive||!self.regionVisible||[self activeBrowserModal])return;
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=[self label:@"Quản lý tiện ích" en:@"Manage add-ons"];
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    list.view.tintColor=self.view.tintColor;
    NSMutableArray<NSDictionary *> *rows=[NSMutableArray array];
    NSMutableArray<NSNumber *> *lengths=[NSMutableArray array];
    NSMutableArray<NSString *> *titles=[NSMutableArray array];
    BOOL scriptOK=[self canImportPackage:@"script"],extensionOK=[self canImportPackage:@"extension"];
    UIColor *scriptColor=UIColor.systemBlueColor,*extensionColor=UIColor.systemPurpleColor;
    [titles addObject:[self label:@"Nhập tiện ích" en:@"Import add-ons"]];
    [lengths addObject:@2];
    [rows addObjectsFromArray:@[
        @{@"title":[self label:@"Nhập Userscript" en:@"Import userscript"],@"icon":@"chevron.left.forwardslash.chevron.right",@"iconColor":scriptColor,@"packageRow":@YES,@"action":@"importScript",@"disabled":@(!scriptOK)},
        @{@"title":[self label:@"Nhập Extension" en:@"Import extension"],@"icon":@"puzzlepiece.extension",@"iconColor":extensionColor,@"packageRow":@YES,@"action":@"importExtension",@"disabled":@(!extensionOK)}
    ]];
    if(self.scriptInFlight){
        [titles addObject:[self label:@"Đang thực thi" en:@"Running"]];
        [lengths addObject:@1];
        [rows addObject:@{@"title":[self label:@"Dừng JavaScript" en:@"Stop JavaScript"],@"detail":[self label:@"Tải lại tab để dừng ngữ cảnh script." en:@"Reload the tab to end the script context."],@"icon":@"stop.circle",@"iconColor":UIColor.systemRedColor,@"packageRow":@YES,@"destructive":@YES,@"action":@"stop"}];
    }
    NSMutableArray<NSDictionary *> *scripts=[NSMutableArray array],*extensions=[NSMutableArray array];
    for(NSDictionary *record in self.scriptLibrary){
        BOOL enabled=[record[@"enabled"] boolValue],automatic=[record[@"automatic"] boolValue]&&[self scriptSupportsAutomaticRun:record];
        BOOL executing=self.scriptInFlight&&[record[@"id"] isEqual:self.executingScriptID];
        BOOL converted=record[@"extensionManifest"]!=nil;
        NSString *status=executing?(self.scriptPauseRequested?(self.scriptCheckpointPaused?[self label:@"Đã tạm dừng" en:@"Paused"]:[self label:@"Chờ checkpoint" en:@"Pause requested"]):[self label:@"Đang chạy" en:@"Running"]):enabled?(automatic?[self label:@"Đã bật · tự chạy" en:@"Enabled · auto"]:[self label:@"Đã bật · thủ công" en:@"Enabled · manual"]):[self label:@"Đã tắt" en:@"Disabled"];
        UIColor *stateColor=executing&&self.scriptPauseRequested?UIColor.systemOrangeColor:((executing||enabled)?UIColor.systemGreenColor:UIColor.secondaryLabelColor);
        NSString *detail=[NSString stringWithFormat:@"%@ · %@\n%@",converted?@"Extension JS":@"Userscript",status,record[@"origin"]];
        NSDictionary *row=@{@"title":record[@"name"],@"detail":detail,@"detailColor":stateColor,@"icon":converted?@"puzzlepiece.extension":@"chevron.left.forwardslash.chevron.right",@"iconColor":converted?extensionColor:scriptColor,@"packageRow":@YES,@"action":@"scriptRecord",@"record":record};
        [(converted?extensions:scripts) addObject:row];
    }
    for(NSDictionary *record in self.extensionLibrary){
        BOOL active=[record[@"id"] isEqual:self.activeExtensionID];
        NSString *status=active?[self label:@"Đang bật" en:@"Active"]:[self label:@"Đã tắt" en:@"Disabled"];
        [extensions addObject:@{@"title":record[@"name"],@"detail":[NSString stringWithFormat:@"Extension CSS · %@\n%@",status,record[@"origin"]],@"detailColor":active?UIColor.systemGreenColor:UIColor.secondaryLabelColor,@"icon":@"puzzlepiece.extension",@"iconColor":extensionColor,@"packageRow":@YES,@"action":@"extensionRecord",@"record":record}];
    }
    [titles addObject:[NSString stringWithFormat:@"%@ (%lu)",[self label:@"Userscript đã nhập" en:@"Installed userscripts"],(unsigned long)scripts.count]];
    [lengths addObject:@(MAX((NSUInteger)1,scripts.count))];
    if(scripts.count)[rows addObjectsFromArray:scripts];
    else [rows addObject:@{@"title":[self label:@"Chưa có Userscript" en:@"No userscripts"],@"icon":@"tray",@"packageRow":@YES,@"disabled":@YES}];
    [titles addObject:[NSString stringWithFormat:@"%@ (%lu)",[self label:@"Extension đã nhập" en:@"Installed extensions"],(unsigned long)extensions.count]];
    [lengths addObject:@(MAX((NSUInteger)1,extensions.count))];
    if(extensions.count)[rows addObjectsFromArray:extensions];
    else [rows addObject:@{@"title":[self label:@"Chưa có Extension" en:@"No extensions"],@"icon":@"tray",@"packageRow":@YES,@"disabled":@YES}];
    list.rows=rows;list.sectionLengths=lengths;list.sectionTitles=titles;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.foregroundInactive||index>=page.rows.count)return;
        NSDictionary *row=page.rows[index];NSString *action=row[@"action"];NSDictionary *record=row[@"record"];
        if(!action||[row[@"disabled"] boolValue])return;
        BOOL scriptImport=[action isEqual:@"importScript"];
        BOOL extensionImport=[action isEqual:@"importExtension"];
        if((scriptImport||extensionImport)&&![o canImportPackage:scriptImport?@"script":@"extension"])return;
        [page.navigationController dismissViewControllerAnimated:YES completion:^{
            if(o.closed||o.foregroundInactive||!o.regionVisible)return;
            if(scriptImport||extensionImport)[o showPackageImportChoices:scriptImport?@"script":@"extension"];
            else if([action isEqual:@"stop"]&&o.scriptInFlight)[o stopScriptExecution];
            else if([action isEqual:@"scriptRecord"]&&[o.scriptLibrary containsObject:record])[o showScriptRecord:record];
            else if([action isEqual:@"extensionRecord"]&&[o.extensionLibrary containsObject:record])[o showExtensionRecord:record];
        }];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];
}
- (void)showPackageImportChoices:(NSString *)kind {
    if(![self canImportPackage:kind]||[self activeBrowserModal])return;
    BOOL script=[kind isEqual:@"script"];
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=script?[self label:@"Nhập Userscript" en:@"Import userscript"]:[self label:@"Nhập Extension" en:@"Import extension"];
    list.sectionTitles=@[script?[self label:@"Nhập và bật · mã tương thích tự chạy khi tải lại" en:@"Import and enable · compatible code runs on next load"]:[self label:@"Nhập và bật · CSS mới thay CSS đang bật" en:@"Import and enable · new CSS replaces active CSS"]];
    list.sectionLengths=@[@(script?2:3)];
    list.view.tintColor=self.view.tintColor;
    list.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemCancel target:list action:@selector(done)];
    NSMutableArray *choices=[NSMutableArray arrayWithArray:@[
        @{@"title":[self label:@"Từ tệp" en:@"From file"],@"detail":script?@".js / .user.js · 256 KB":@"ZIP / CRX · 8 MB",@"icon":@"folder",@"packageRow":@YES,@"action":@"file"},
        @{@"title":[self label:@"Từ URL" en:@"From URL"],@"detail":script?@"HTTP → HTTPS · 256 KB":@"HTTP → HTTPS · ZIP / CRX · 8 MB",@"icon":@"link",@"packageRow":@YES,@"action":@"url"}
    ]];
    if(!script)[choices insertObject:@{@"title":[self label:@"Từ thư mục" en:@"From folder"],@"detail":@"manifest.json",@"icon":@"folder",@"packageRow":@YES,@"action":@"folder"} atIndex:1];
    list.rows=choices;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;__weak WKWebView *tab=self.web;
    NSUInteger epoch=self.documentEpoch;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:^{TDPrivateBrowser *o=weakSelf;if(o&&o.web==tab&&o.documentEpoch==epoch)[o showExtensionManager];}];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.web!=tab||o.documentEpoch!=epoch||index>=page.rows.count||![o canImportPackage:kind])return;
        NSString *action=page.rows[index][@"action"];
        [page.navigationController dismissViewControllerAnimated:YES completion:^{
            if(o.web!=tab||o.documentEpoch!=epoch||![o canImportPackage:kind])return;
            if([action isEqual:@"file"])[o pickImport:kind];
            else if([action isEqual:@"folder"])[o pickImport:kind folder:YES];
            else if([action isEqual:@"url"])[o showURLImport:kind];
        }];
    };
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];
}
- (void)showImportedFiles:(NSDictionary *)record {
    if(self.closed||self.extensionLoading||![self.extensionLibrary containsObject:record])return;
    NSDictionary *styles=record[@"styles"];
    TDMenu *menu=[TDMenu menuWithTitle:[self label:@"File đã nhập" en:@"Imported files"] message:record[@"name"]];
    __weak typeof(self) weakSelf=self;
    for(NSString *file in [[styles allKeys] sortedArrayUsingSelector:@selector(compare:)]){
        [menu addAction:[TDMenuAction actionWithTitle:file icon:@"doc.text" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){(void)a;[weakSelf afterSheet:^{[weakSelf editImportedRecord:record file:file];}];}]];
    }
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Đóng" en:@"Close"] icon:@"xmark" style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (void)editImportedRecord:(NSDictionary *)record file:(NSString *)file {
    BOOL css=file!=nil;
    NSMutableArray *library=css?self.extensionLibrary:self.scriptLibrary;
    if(self.closed||self.foregroundInactive||self.clearingBrowserData||self.running||self.paused||self.scriptInFlight||self.extensionLoading||![library containsObject:record])return;
    NSString *original=css?[[NSString alloc] initWithData:[[NSData alloc] initWithBase64EncodedString:record[@"styles"][file] options:0] encoding:NSUTF8StringEncoding]:record[@"source"];
    if(!original)return;
    UIViewController *editor=[UIViewController new];editor.title=css?file:record[@"name"];editor.view.backgroundColor=UIColor.systemBackgroundColor;
    UITextView *code=[UITextView new];code.text=original;code.font=[UIFont monospacedSystemFontOfSize:13 weight:UIFontWeightRegular];code.autocorrectionType=UITextAutocorrectionTypeNo;code.autocapitalizationType=UITextAutocapitalizationTypeNone;code.smartQuotesType=UITextSmartQuotesTypeNo;code.smartDashesType=UITextSmartDashesTypeNo;code.smartInsertDeleteType=UITextSmartInsertDeleteTypeNo;code.translatesAutoresizingMaskIntoConstraints=NO;
    [editor.view addSubview:code];UILayoutGuide *safe=editor.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[[code.topAnchor constraintEqualToAnchor:safe.topAnchor],[code.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:8],[code.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-8],[code.bottomAnchor constraintEqualToAnchor:editor.view.keyboardLayoutGuide.topAnchor]]];
    __weak typeof(self) weakSelf=self;__weak UIViewController *weakEditor=editor;__weak UITextView *weakCode=code;
    editor.navigationItem.leftBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemCancel primaryAction:[UIAction actionWithHandler:^(UIAction *a){(void)a;[weakEditor.navigationController dismissViewControllerAnimated:YES completion:nil];}] menu:nil];
    editor.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithPrimaryAction:[UIAction actionWithTitle:[self label:@"Lưu" en:@"Save"] image:nil identifier:nil handler:^(UIAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;UIViewController *page=weakEditor;
        if(!o||!page||o.closed||o.foregroundInactive||o.clearingBrowserData||o.running||o.paused||o.scriptInFlight||o.extensionLoading)return;
        NSMutableArray *target=css?o.extensionLibrary:o.scriptLibrary;NSUInteger index=[target indexOfObject:record];
        if(index==NSNotFound)return;
        NSString *source=weakCode.text;NSData *bytes=[source dataUsingEncoding:NSUTF8StringEncoding];
        NSString *failure=nil;
        unichar zero=0;NSString *nul=[NSString stringWithCharacters:&zero length:1];
        NSString *trim=[source stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if(!trim.length||!bytes.length||bytes.length>(css?65536:262144)||[source rangeOfString:nul].location!=NSNotFound||(!css&&[trim hasPrefix:@"<"]))failure=[o label:@"Nội dung tệp không hợp lệ hoặc vượt dung lượng." en:@"Invalid file content or size limit exceeded."];
        if(!failure&&css&&[record[@"id"] isEqual:o.activeExtensionID]&&![o removeExtension])failure=[o label:@"Không thể tắt extension đang chạy." en:@"Could not disable active extension."];
        if(!failure){
            NSMutableDictionary *updated=[record mutableCopy];updated[@"enabled"]=@NO;
            if(css){NSMutableDictionary *styles=[record[@"styles"] mutableCopy];styles[file]=[bytes base64EncodedStringWithOptions:0];updated[@"styles"]=styles;}
            else{updated[@"source"]=source;updated[@"automatic"]=@NO;[updated removeObjectForKey:@"automaticEligible"];}
            target[index]=updated;
            if(![o saveLibrary]){target[index]=record;failure=[o label:@"Không lưu được file." en:@"Could not save file."];}
            else{
                [o.scriptLogs removeObjectForKey:record[@"id"]];
                [page.navigationController dismissViewControllerAnimated:YES completion:nil];
                [o notice:[o label:@"Đã lưu; tiện ích đã tắt. Tải lại trang và bật lại sau khi kiểm tra." en:@"Saved and disabled. Reload and review before enabling again."]];
                return;
            }
        }
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:failure message:nil preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];[page presentViewController:alert animated:YES completion:nil];
    }] menu:nil];
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:editor];nav.modalInPresentation=YES;
    [self presentBrowserModal:nav];
}
- (void)showScriptTools {
    TDMenu *menu=[TDMenu menuWithTitle:@"Userscript"
        message:[NSString stringWithFormat:@"%@ %lu/12",[self label:@"Thư viện" en:@"Library"],(unsigned long)self.scriptLibrary.count]];
    __weak typeof(self) weakSelf=self;
    TDMenuAction *import=[TDMenuAction actionWithTitle:[self label:@"Nhập file .js / .user.js" en:@"Import .js / .user.js"] icon:@"doc.badge.plus" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        [weakSelf afterSheet:^{[weakSelf pickImport:@"script"];}];
    }];
    import.enabled=self.libraryURL!=nil&&self.scriptLibrary.count<12;[menu addAction:import];
    for(NSDictionary *record in self.scriptLibrary){
        NSString *title=[NSString stringWithFormat:@"%@ %@",[record[@"enabled"] boolValue]?@"●":@"○",record[@"name"]];
        [menu addAction:[TDMenuAction actionWithTitle:title icon:@"puzzlepiece.extension" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
            [weakSelf afterSheet:^{[weakSelf showScriptRecord:record];}];
        }]];
    }
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Đóng" en:@"Close"] icon:@"xmark" style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (void)setScriptEnabled:(BOOL)enabled record:(NSDictionary *)record {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.extensionLoading)return;
    NSUInteger index=[self.scriptLibrary indexOfObject:record];if(index==NSNotFound)return;
    if(enabled&&(self.scriptInFlight||self.running||self.paused||![record[@"origin"] isEqualToString:TDOrigin(self.web.URL)]))return;
    NSMutableDictionary *updated=[record mutableCopy];
    updated[@"enabled"]=@(enabled);
    // Preserve an explicit manual-mode preference across off/on toggles.
    updated[@"automatic"]=@(enabled&&![record[@"manualOnly"] boolValue]&&[self scriptSupportsAutomaticRun:record]);
    self.scriptLibrary[index]=updated;
    if(![self saveLibrary]){self.scriptLibrary[index]=record;[self notice:[self label:@"Không lưu được thay đổi" en:@"Could not save change"]];return;}
    if(!enabled){
        [self.autoScriptQueue removeObject:record[@"id"]];
        if(self.scriptInFlight&&[record[@"id"] isEqual:self.executingScriptID]){
            [self stopScriptExecution];return;
        }
        [self notice:[self label:@"Đã tắt" en:@"Disabled"]];
    }else [self notice:[updated[@"automatic"] boolValue]?[self label:@"Đã bật · tự chạy từ lần tải trang tiếp theo" en:@"Enabled · automatic on next page load"]:[self label:@"Đã bật · chạy thủ công" en:@"Enabled · manual execution"]];
}
- (void)setScriptAutomatic:(BOOL)automatic record:(NSDictionary *)record {
    if(self.closed||self.foregroundInactive||!self.regionVisible||self.clearingBrowserData||self.scriptInFlight||self.running||self.paused||self.extensionLoading)return;
    NSUInteger index=[self.scriptLibrary indexOfObject:record];
    if(index==NSNotFound||![record[@"enabled"] boolValue])return;
    if(automatic&&(![self scriptSupportsAutomaticRun:record]||![record[@"origin"] isEqual:TDOrigin(self.web.URL)])){
        [self notice:[self label:@"Script không đủ điều kiện tự chạy trên tab này." en:@"Script cannot run automatically on this tab."]];return;
    }
    NSMutableDictionary *updated=[record mutableCopy];updated[@"manualOnly"]=@(!automatic);updated[@"automatic"]=@(automatic);
    self.scriptLibrary[index]=updated;
    if(![self saveLibrary]){self.scriptLibrary[index]=record;[self notice:[self label:@"Không lưu được thay đổi." en:@"Could not save change."]];return;}
    if(!automatic)[self.autoScriptQueue removeObject:record[@"id"]];
    [self showScriptRecord:updated];
}
- (BOOL)canCheckScriptVersion:(NSDictionary *)record {
    return self.web&&!self.closed&&self.regionVisible&&!self.foregroundInactive&&!self.clearingBrowserData&&
        !self.importPicker&&!self.pendingImportURL&&!self.fileReadInFlight&&!self.packageDownload&&
        !self.running&&!self.paused&&!self.scriptInFlight&&!self.extensionLoading&&
        [self.scriptLibrary containsObject:record]&&!record[@"extensionManifest"];
}
- (void)checkScriptVersion:(NSDictionary *)record {
    if(![self canCheckScriptVersion:record]||[self activeBrowserModal])return;
    NSURL *url=TDVersionCheckURL(TDMetadata(record[@"source"]));
    if(!url)return;
    __weak typeof(self) weakSelf=self;__weak WKWebView *tab=self.web;NSUInteger epoch=self.documentEpoch;
    UIAlertController *confirm=[UIAlertController alertControllerWithTitle:[self label:@"Kiểm tra phiên bản" en:@"Check version"]
        message:[NSString stringWithFormat:@"%@\n%@",url.absoluteString,[self label:@"Tải phản hồi từ URL và chỉ đọc metadata để so sánh phiên bản. Không cài đặt hay chạy mã mới. Máy chủ có thể chuyển hướng HTTPS." en:@"Download the URL response and read metadata only to compare versions. No new code is installed or executed. HTTPS redirects may occur."]] preferredStyle:UIAlertControllerStyleAlert];
    [confirm addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [confirm addAction:[UIAlertAction actionWithTitle:[self label:@"Kiểm tra" en:@"Check"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
        (void)action;[weakSelf afterSheet:^{[weakSelf downloadScriptVersion:record url:url tab:tab epoch:epoch];}];
    }]];
    [self presentBrowserModal:confirm];
}
- (void)downloadScriptVersion:(NSDictionary *)record url:(NSURL *)url tab:(WKWebView *)tab epoch:(NSUInteger)epoch {
    if(![self canCheckScriptVersion:record]||[self activeBrowserModal]||!tab||self.web!=tab||self.documentEpoch!=epoch||
        ![url isEqual:TDVersionCheckURL(TDMetadata(record[@"source"]))])return;
    [self.tabSync invalidateControlCapture];[self cancelSavedHomePreload];
    TDPackageDownload *download=[TDPackageDownload new];self.packageDownload=download;
    UIAlertController *progress=[UIAlertController alertControllerWithTitle:[self label:@"Đang kiểm tra…" en:@"Checking…"] message:url.host preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf=self;__weak TDPackageDownload *weakDownload=download;
    [progress addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:^(UIAlertAction *a){(void)a;[weakSelf cancelURLImport];}]];
    self.packageProgress=progress;[self presentBrowserModal:progress];
    if(self.browserModal!=progress){[self cancelURLImport];return;}
    [download start:url limit:262144 completion:^(NSData *data,NSString *name,NSString *reason){
        (void)name;TDPrivateBrowser *o=weakSelf;if(!o||!weakDownload||o.packageDownload!=weakDownload)return;
        UIAlertController *modal=o.packageProgress;o.packageProgress=nil;o.packageDownload=nil;
        void (^finish)(void)=^{
            TDPrivateBrowser *owner=weakSelf;
            if(!owner||![owner canCheckScriptVersion:record]||owner.web!=tab||owner.documentEpoch!=epoch)return;
            NSString *source=data.length?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
            NSDictionary *local=TDMetadata(record[@"source"]),*remote=source?TDMetadata(source):@{};
            NSString *old=local[@"version"],*next=remote[@"version"];
            if(!old.length||!next.length||![local[@"name"] length]||![local[@"name"] isEqual:remote[@"name"]]||
                ![(local[@"namespace"]?:@"") isEqual:(remote[@"namespace"]?:@"")]||[remote[@"metadataOverflow"] boolValue]){
                [owner notice:data?[owner label:@"Không xác minh được tên, namespace hoặc phiên bản từ metadata trả về." en:@"Could not verify name, namespace or version from returned metadata."]:[owner label:@"Không tải được thông tin phiên bản qua HTTPS." en:@"Could not download version metadata over HTTPS."]];return;
            }
            NSNumber *order=TDVersionOrder(old,next);
            NSString *status=[old isEqual:next]||(order&&order.integerValue==0)?[owner label:@"Đang dùng cùng phiên bản." en:@"Same version."]:
                order?order.integerValue>0?[owner label:@"Có phiên bản mới hơn." en:@"A newer version is available."]:[owner label:@"Máy chủ cung cấp phiên bản cũ hơn." en:@"Server offers an older version."]:
                [owner label:@"Phiên bản khác; không xác định thứ tự phiên bản." en:@"Different version; version ordering unknown."];
            [owner notice:[NSString stringWithFormat:@"%@\n%@ → %@\n%@",status,old,next,[owner label:@"Chưa thay đổi mã đã cài." en:@"Installed code unchanged."]]];
        };
        if(modal.presentingViewController||modal.isBeingPresented)[modal dismissViewControllerAnimated:YES completion:finish];else finish();
    }];
}
- (void)showScriptCompatibility:(NSDictionary *)record {
    if(self.closed||self.foregroundInactive||!self.regionVisible||[self activeBrowserModal]||![self.scriptLibrary containsObject:record])return;
    NSDictionary *meta=TDMetadata(record[@"source"]);
    NSArray *unsupported=TDUnsupportedScriptGrants(meta);
    BOOL network=TDHasNetworkGrant(meta),eligible=[self scriptSupportsAutomaticRun:record];
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];
    list.title=[self label:@"Tương thích Userscript" en:@"Userscript compatibility"];
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    NSMutableArray *rows=[NSMutableArray array],*titles=[NSMutableArray array],*lengths=[NSMutableArray array];
    [titles addObject:[self label:@"Thông tin và phạm vi" en:@"Information and scope"]];[lengths addObject:@4];
    [rows addObject:@{@"title":record[@"name"],@"detail":meta[@"version"]?:@"—",@"icon":@"doc.text",@"packageRow":@YES,@"disabled":@YES}];
    [rows addObject:@{@"title":[self label:@"Website được cấp phạm vi" en:@"Approved website"],@"detail":record[@"origin"],@"icon":@"globe",@"packageRow":@YES,@"disabled":@YES}];
    [rows addObject:@{@"title":[self label:@"Thời điểm chạy yêu cầu" en:@"Requested timing"],@"detail":meta[@"run-at"]?:[self label:@"Không khai báo" en:@"Not declared"],@"icon":@"clock",@"packageRow":@YES,@"disabled":@YES}];
    BOOL ruleOK=TDMetadataRulesValid(meta),pageOK=TDRecordAllowsURL(record,self.web.URL);
    [rows addObject:@{@"title":[self label:@"URL của tab hiện tại" en:@"Current tab URL"],@"detail":!ruleOK?[self label:@"Quy tắc không hợp lệ hoặc chưa hỗ trợ" en:@"Invalid or unsupported rules"]:pageOK?[self label:@"Khớp phạm vi" en:@"Matches scope"]:[self label:@"Không khớp phạm vi" en:@"Outside scope"],@"titleColor":pageOK?UIColor.systemGreenColor:UIColor.systemOrangeColor,@"packageRow":@YES,@"disabled":@YES}];
    [titles addObject:[self label:@"API yêu cầu" en:@"Requested APIs"]];NSUInteger before=rows.count;
    for(NSString *grant in meta[@"grant"]?:@[]){
        BOOL supported=[TDSupportedScriptGrants() containsObject:grant];
        BOOL networkAPI=[@[@"GM_xmlhttpRequest",@"GM.xmlHttpRequest"] containsObject:grant];
        BOOL listenerAPI=[@[@"GM_addValueChangeListener",@"GM_removeValueChangeListener",@"GM.addValueChangeListener",@"GM.removeValueChangeListener"] containsObject:grant];
        BOOL limited=networkAPI||listenerAPI;
        [rows addObject:@{@"title":grant,@"detail":!supported?[self label:@"Chưa hỗ trợ" en:@"Unsupported"]:networkAPI?[self label:@"HTTPS / CORS · thủ công" en:@"HTTPS / CORS · manual"]:listenerAPI?[self label:@"Trong lần chạy hiện tại" en:@"Current run only"]:[self label:@"Đã hỗ trợ" en:@"Supported"],@"titleColor":supported?(limited?UIColor.systemOrangeColor:UIColor.systemGreenColor):UIColor.systemRedColor,@"icon":supported?@"checkmark.circle":@"xmark.circle",@"packageRow":@YES,@"disabled":@YES}];
    }
    if(rows.count==before)[rows addObject:@{@"title":[self label:@"Không khai báo API" en:@"No declared APIs"],@"packageRow":@YES,@"disabled":@YES}];
    [lengths addObject:@(rows.count-before)];
    [titles addObject:[self label:@"Điều kiện chạy" en:@"Execution conditions"]];before=rows.count;
    [rows addObject:@{@"title":eligible?[self label:@"Có thể tự chạy" en:@"Automatic eligible"]:[self label:@"Không đủ điều kiện tự chạy" en:@"Not eligible for automatic run"],@"detail":eligible?[self label:@"Chỉ trên website đã cấp phạm vi" en:@"Only on approved website"]:[self label:@"Kiểm tra quyền, phạm vi và thời điểm chạy" en:@"Check grants, scope and timing"],@"packageRow":@YES,@"disabled":@YES}];
    if(network)[rows addObject:@{@"title":@"@connect",@"detail":[meta[@"connect"] count]?[meta[@"connect"] componentsJoinedByString:@"\n"]:[self label:@"Chỉ cùng origin" en:@"Same origin only"],@"packageRow":@YES,@"disabled":@YES}];
    for(NSString *key in @[@"match",@"exclude-match",@"include",@"exclude",@"require",@"resource"]){
        NSArray *values=meta[key];if(!values.count)continue;
        [rows addObject:@{@"title":[@"@" stringByAppendingString:key],@"detail":[values componentsJoinedByString:@"\n"],@"packageRow":@YES,@"disabled":@YES}];
    }
    for(NSString *key in @[@"updateurl",@"downloadurl",@"homepageurl"]){NSString *value=meta[key];if(value.length)[rows addObject:@{@"title":[@"@" stringByAppendingString:key],@"detail":value,@"packageRow":@YES,@"disabled":@YES}];}
    if(!ruleOK||unsupported.count||[meta[@"require"] count]||[meta[@"resource"] count]||([meta[@"connect"] count]&&!network))
        [rows addObject:@{@"title":[self label:@"Có yêu cầu chưa hỗ trợ" en:@"Unsupported requirements"],@"detail":[self label:@"Không thể chạy cho đến khi tương thích." en:@"Cannot execute until compatible."],@"titleColor":UIColor.systemRedColor,@"packageRow":@YES,@"disabled":@YES}];
    [lengths addObject:@(rows.count-before)];list.rows=rows;list.sectionTitles=titles;list.sectionLengths=lengths;
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:^{[weakSelf showScriptRecord:record];}];};
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];[self presentBrowserModal:nav];
}
- (void)refreshRunningScriptPanel:(TDBrowserList *)list record:(NSDictionary *)record {
    BOOL active=self.scriptInFlight&&[record[@"id"] isEqual:self.executingScriptID];
    NSMutableArray *rows=[NSMutableArray array];
    if(!active){
        [rows addObject:@{@"title":self.scriptInFlight?[self label:@"Một script khác đang chạy" en:@"Another script is running"]:[self label:@"Đã kết thúc lần chạy" en:@"Run ended"],@"titleColor":UIColor.secondaryLabelColor,@"disabled":@YES}];
    }else{
        NSString *status=self.scriptPauseRequested?(self.scriptCheckpointPaused?[self label:@"Đã tạm dừng" en:@"Paused"]:[self label:@"Đang chờ checkpoint" en:@"Waiting for checkpoint"]):[self label:@"Đang chạy" en:@"Running"];
        [rows addObject:@{@"title":status,@"titleColor":self.scriptPauseRequested?UIColor.systemOrangeColor:UIColor.systemGreenColor,@"disabled":@YES}];
        if(self.executingScriptCooperative&&self.executingScriptWeb==self.web){
            BOOL resume=self.scriptPauseRequested;
            [rows addObject:@{@"title":resume?[self label:@"Tiếp tục" en:@"Resume"]:[self label:@"Tạm dừng" en:@"Pause"],@"titleColor":resume?UIColor.systemGreenColor:UIColor.systemOrangeColor,@"action":@"pause",@"disabled":@(self.scriptPauseChanging)}];
        }
        [rows addObject:@{@"title":[self label:@"Tắt" en:@"Disable"],@"destructive":@YES,@"action":@"disable"}];
        [rows addObject:@{@"title":[self label:@"Dừng lần chạy này" en:@"Stop current run"],@"destructive":@YES,@"action":@"stop"}];
    }
    if(![list.rows isEqualToArray:rows]){list.rows=rows;[list.tableView reloadData];}
}
- (void)showRunningScriptPanel:(NSDictionary *)record {
    if([self activeBrowserModal])return;
    TDBrowserList *list=[[TDBrowserList alloc] initWithStyle:UITableViewStyleInsetGrouped];list.title=record[@"name"];
    list.navigationItem.rightBarButtonItem=[[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemDone target:list action:@selector(done)];
    __weak typeof(self) weakSelf=self;__weak TDBrowserList *weakList=list;
    list.onClose=^{[weakList.navigationController dismissViewControllerAnimated:YES completion:nil];};
    list.onSelect=^(NSUInteger index){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||index>=page.rows.count||!o.scriptInFlight||![record[@"id"] isEqual:o.executingScriptID])return;
        NSString *action=page.rows[index][@"action"];
        if([action isEqual:@"pause"]){[o setCooperativeScriptPaused:!o.scriptPauseRequested];[o refreshRunningScriptPanel:page record:record];return;}
        if([action isEqual:@"disable"]||[action isEqual:@"stop"]){
            [page.navigationController dismissViewControllerAnimated:YES completion:^{
                if([action isEqual:@"disable"]){
                    for(NSDictionary *current in [o.scriptLibrary copy])if([current[@"id"] isEqual:record[@"id"]]){[o setScriptEnabled:NO record:current];break;}
                }
                else if([record[@"id"] isEqual:o.executingScriptID])[o stopScriptExecution];
            }];
        }
    };
    [self refreshRunningScriptPanel:list record:record];
    UINavigationController *nav=[[UINavigationController alloc] initWithRootViewController:list];
    [self presentBrowserModal:nav];if(self.browserModal!=nav)return;
    self.scriptRunPanel=list;
    // Refresh in place; the one action changes label/color without dismissing the panel.
    [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *timer){
        TDPrivateBrowser *o=weakSelf;TDBrowserList *page=weakList;
        if(!o||!page||o.closed||o.scriptRunPanel!=page||[o activeBrowserModal]!=page.navigationController){[timer invalidate];return;}
        [o refreshRunningScriptPanel:page record:record];
        if(o.scriptPauseRequested&&!o.scriptCheckpointPaused)[o pollScriptCheckpoint];
    }];
}
- (void)showScriptRecord:(NSDictionary *)record {
    if(![self.scriptLibrary containsObject:record])return;
    if(self.scriptInFlight){
        [self showRunningScriptPanel:record];return;
    }
    NSDictionary *metadata=TDMetadata(record[@"source"]);
    NSString *detail=[NSString stringWithFormat:@"%@ · %@\n%@",
        metadata[@"version"]?:@"—",record[@"origin"],![record[@"enabled"] boolValue]?[self label:@"Đã tắt" en:@"Disabled"]:([record[@"automatic"] boolValue]&&[self scriptSupportsAutomaticRun:record])?[self label:@"Tự chạy sau khi tải trang." en:@"Automatic run after page load."]:[self label:@"Chạy thủ công, không tự cấp quyền từ metadata." en:@"Manual execution; metadata does not grant access."]];
    TDMenu *menu=[TDMenu menuWithTitle:record[@"name"] message:detail];
    __weak typeof(self) weakSelf=self;
    BOOL enabled=[record[@"enabled"] boolValue];
    TDMenuAction *run=[TDMenuAction actionWithTitle:[self label:@"Chạy một lần" en:@"Run once"] icon:@"play.circle" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        [weakSelf afterSheet:^{
            TDPrivateBrowser *o=weakSelf;
            if(![o.scriptLibrary containsObject:record]||![record[@"enabled"] boolValue])return;
            o.scriptID=record[@"id"];o.scriptSource=record[@"source"];o.scriptName=record[@"name"];o.scriptOrigin=record[@"origin"];[o confirmScript];
        }];
    }];
    run.enabled=enabled&&!self.scriptInFlight&&TDRecordAllowsURL(record,self.web.URL)&&!self.web.loading;if(run.enabled)[menu addAction:run];
    TDMenuAction *toggle=[TDMenuAction actionWithTitle:enabled?[self label:@"Tắt" en:@"Disable"]:[self label:@"Bật" en:@"Enable"] icon:@"power" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;if(!o||o.closed||o.foregroundInactive)return;
        if(enabled){[o setScriptEnabled:NO record:record];return;}
        BOOL autoEligible=![record[@"manualOnly"] boolValue]&&[o scriptSupportsAutomaticRun:record];
        WKWebView *tab=o.web;NSUInteger epoch=o.documentEpoch;
        [o afterSheet:^{
            if(o.closed||o.foregroundInactive||o.web!=tab||o.documentEpoch!=epoch||![record[@"origin"] isEqualToString:TDOrigin(tab.URL)]||![o.scriptLibrary containsObject:record])return;
            UIAlertController *confirm=[UIAlertController alertControllerWithTitle:[o label:@"Bật Userscript?" en:@"Enable userscript?"]
                message:[NSString stringWithFormat:@"%@\n%@\n%@",record[@"name"],record[@"origin"],autoEligible?
                    [o label:@"Script tương thích sẽ tự chạy sau khi tải trang. Chỉ bật mã đã kiểm tra trên website bạn được phép sử dụng." en:@"Compatible script runs after page load. Only enable reviewed code on authorized sites."]:
                    [o label:@"Script này chỉ hỗ trợ chạy thủ công. Chỉ bật mã đã kiểm tra." en:@"This script supports manual execution only. Only enable reviewed code."]] preferredStyle:UIAlertControllerStyleAlert];
            [confirm addAction:[UIAlertAction actionWithTitle:[o label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
            [confirm addAction:[UIAlertAction actionWithTitle:[o label:@"Bật" en:@"Enable"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *action){
                (void)action;if(o.web==tab&&o.documentEpoch==epoch)[o setScriptEnabled:YES record:record];
            }]];
            [o presentBrowserModal:confirm];
        }];
    }];
    toggle.enabled=enabled||[record[@"origin"] isEqualToString:TDOrigin(self.web.URL)];
    [menu addAction:toggle];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Kiểm tra tương thích" en:@"Compatibility report"] icon:@"checkmark.shield" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        (void)a;[weakSelf afterSheet:^{[weakSelf showScriptCompatibility:record];}];
    }]];
    if(!record[@"extensionManifest"]&&TDVersionCheckURL(metadata)){
        [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Kiểm tra phiên bản mới" en:@"Check for new version"] icon:@"arrow.clockwise" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
            (void)a;[weakSelf afterSheet:^{[weakSelf checkScriptVersion:record];}];
        }]];
    }
    BOOL autoMode=[record[@"automatic"] boolValue]&&[self scriptSupportsAutomaticRun:record];
    if(enabled&&[self scriptSupportsAutomaticRun:record]){
        [menu addAction:[TDMenuAction actionWithTitle:autoMode?[self label:@"Chuyển sang chạy thủ công" en:@"Switch to manual"]:[self label:@"Bật tự chạy" en:@"Enable automatic run"] icon:@"bolt.circle" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
            (void)a;[weakSelf afterSheet:^{[weakSelf setScriptAutomatic:!autoMode record:record];}];
        }]];
    }
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Xem mã nguồn" en:@"View source"] icon:@"chevron.left.forwardslash.chevron.right" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        [weakSelf afterSheet:^{
            TDPrivateBrowser *o=weakSelf;if(!o)return;
            UIViewController *reader=[UIViewController new];reader.view.backgroundColor=UIColor.systemBackgroundColor;
            UITextView *source=[UITextView new];source.text=record[@"source"];source.editable=NO;source.font=[UIFont monospacedSystemFontOfSize:12 weight:UIFontWeightRegular];source.translatesAutoresizingMaskIntoConstraints=NO;
            UIButton *close=[UIButton buttonWithType:UIButtonTypeSystem];[close setTitle:[o label:@"Đóng" en:@"Close"] forState:UIControlStateNormal];close.translatesAutoresizingMaskIntoConstraints=NO;
            __weak UIViewController *weakReader=reader;
            [close addAction:[UIAction actionWithHandler:^(UIAction *action){[weakReader dismissViewControllerAnimated:YES completion:nil];}] forControlEvents:UIControlEventTouchUpInside];
            [reader.view addSubview:close];[reader.view addSubview:source];UILayoutGuide *g=reader.view.safeAreaLayoutGuide;
            [NSLayoutConstraint activateConstraints:@[[close.topAnchor constraintEqualToAnchor:g.topAnchor],[close.trailingAnchor constraintEqualToAnchor:g.trailingAnchor constant:-16],[close.heightAnchor constraintEqualToConstant:44],[source.topAnchor constraintEqualToAnchor:close.bottomAnchor],[source.leadingAnchor constraintEqualToAnchor:g.leadingAnchor],[source.trailingAnchor constraintEqualToAnchor:g.trailingAnchor],[source.bottomAnchor constraintEqualToAnchor:g.bottomAnchor]]];
            [o presentBrowserModal:reader];
        }];
    }]];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Chỉnh sửa file JavaScript" en:@"Edit JavaScript file"] icon:@"pencil" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        (void)a;[weakSelf afterSheet:^{[weakSelf editImportedRecord:record file:nil];}];
    }]];
    NSArray *logs=self.scriptLogs[record[@"id"]];
    if(logs.count)[menu addAction:[TDMenuAction actionWithTitle:[self label:@"Nhật ký lần chạy" en:@"Last run log"] icon:@"list.bullet.rectangle" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        [weakSelf afterSheet:^{
            TDPrivateBrowser *o=weakSelf;if(!o)return;
            UIAlertController *log=[UIAlertController alertControllerWithTitle:[o label:@"Nhật ký" en:@"Log"] message:[logs componentsJoinedByString:@"\n"] preferredStyle:UIAlertControllerStyleAlert];
            [log addAction:[UIAlertAction actionWithTitle:[o label:@"Đóng" en:@"Close"] style:UIAlertActionStyleCancel handler:nil]];
            [o presentBrowserModal:log];
        }];
    }]];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Xóa dữ liệu script" en:@"Clear script data"] icon:@"trash" style:UIAlertActionStyleDestructive handler:^(TDMenuAction *a){
        TDPrivateBrowser *o=weakSelf;if(!o||o.scriptInFlight)return;
        NSUInteger index=[o.scriptLibrary indexOfObject:record];if(index==NSNotFound)return;
        NSMutableDictionary *updated=[record mutableCopy];[updated removeObjectForKey:@"values"];
        o.scriptLibrary[index]=updated;
        if(![o saveLibrary]){o.scriptLibrary[index]=record;[o notice:[o label:@"Không lưu được thay đổi" en:@"Could not save change"]];}
        else [o.scriptLogs removeObjectForKey:record[@"id"]];
    }]];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Gỡ script" en:@"Remove script"] icon:@"trash" style:UIAlertActionStyleDestructive handler:^(TDMenuAction *a){
        TDPrivateBrowser *o=weakSelf;NSUInteger index=[o.scriptLibrary indexOfObject:record];if(!o||index==NSNotFound)return;
        [o.scriptLibrary removeObjectAtIndex:index];
        if(![o saveLibrary]){[o.scriptLibrary insertObject:record atIndex:index];[o notice:[o label:@"Không lưu được thay đổi" en:@"Could not save change"]];}
        [o.scriptLogs removeObjectForKey:record[@"id"]];o.scriptID=nil;o.scriptSource=nil;o.scriptName=nil;o.scriptOrigin=nil;
    }]];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Đóng" en:@"Close"] icon:@"xmark" style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (void)showExtensionTools {
    TDMenu *menu=[TDMenu menuWithTitle:[self label:@"Extension bên thứ ba" en:@"Third-party extension"]
        message:[NSString stringWithFormat:@"%lu/12 · ZIP / CRX / Folder",(unsigned long)self.extensionLibrary.count]];
    __weak typeof(self) weakSelf=self;
    TDMenuAction *install=[TDMenuAction actionWithTitle:[self label:@"Nhập ZIP, CRX hoặc thư mục" en:@"Import ZIP, CRX or folder"] icon:@"folder.badge.plus" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        [weakSelf afterSheet:^{[weakSelf pickImport:@"extension"];}];
    }];
    install.enabled=self.libraryURL!=nil&&self.extensionController!=nil&&!self.extensionLoading&&self.extensionLibrary.count<12&&TDOrigin(self.web.URL).length>0;
    [menu addAction:install];
    for(NSDictionary *record in self.extensionLibrary){
        NSString *title=[NSString stringWithFormat:@"%@ %@",[record[@"id"] isEqual:self.activeExtensionID]?@"●":@"○",record[@"name"]];
        [menu addAction:[TDMenuAction actionWithTitle:title icon:@"puzzlepiece.extension" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
            [weakSelf afterSheet:^{[weakSelf showExtensionRecord:record];}];
        }]];
    }
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Đóng" en:@"Close"] icon:@"xmark" style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (void)showExtensionRecord:(NSDictionary *)record {
    if(![self.extensionLibrary containsObject:record]||self.extensionLoading||self.clearingBrowserData)return;
    BOOL active=[record[@"id"] isEqual:self.activeExtensionID];
    TDMenu *menu=[TDMenu menuWithTitle:record[@"name"] message:[NSString stringWithFormat:@"%@\n%@",record[@"origin"],active?[self label:@"Đã bật" en:@"Enabled"]:[self label:@"Đã tắt" en:@"Disabled"]]];
    __weak typeof(self) weakSelf=self;
    TDMenuAction *toggle=[TDMenuAction actionWithTitle:active?[self label:@"Tắt" en:@"Disable"]:[self label:@"Bật" en:@"Enable"] icon:@"power" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        TDPrivateBrowser *o=weakSelf;if(!o)return;
        if(active){BOOL ok=[o removeExtension];[o notice:ok?[o label:@"Đã tắt. Tải lại trang." en:@"Disabled. Reload page."]:[o label:@"Không tắt được; đóng trình duyệt." en:@"Could not disable; close browser."]];}
        else [o afterSheet:^{[o activateExtension:record];}];
    }];
    toggle.enabled=active||(!self.extensionContext&&!self.extensionLoading&&self.extensionController&&[record[@"origin"] isEqualToString:TDOrigin(self.web.URL)]);
    [menu addAction:toggle];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Quản lý / chỉnh sửa file CSS" en:@"Manage / edit CSS files"] icon:@"folder" style:UIAlertActionStyleDefault handler:^(TDMenuAction *a){
        (void)a;[weakSelf afterSheet:^{[weakSelf showImportedFiles:record];}];
    }]];
    TDMenuAction *remove=[TDMenuAction actionWithTitle:[self label:@"Gỡ extension" en:@"Remove extension"] icon:@"trash" style:UIAlertActionStyleDestructive handler:^(TDMenuAction *a){
        TDPrivateBrowser *o=weakSelf;if(!o)return;
        if(active&&![o removeExtension])return;
        NSUInteger index=[o.extensionLibrary indexOfObject:record];if(index==NSNotFound)return;
        [o.extensionLibrary removeObjectAtIndex:index];
        if(![o saveLibrary]){[o.extensionLibrary insertObject:record atIndex:index];[o notice:[o label:@"Không lưu được thay đổi" en:@"Could not save change"]];}
    }];
    remove.enabled=!self.extensionLoading;[menu addAction:remove];
    [menu addAction:[TDMenuAction actionWithTitle:[self label:@"Đóng" en:@"Close"] icon:@"xmark" style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (BOOL)canImportPackage:(NSString *)kind {
    if([self.pageFailures objectForKey:self.web]||self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.importPicker||self.pendingImportURL||self.fileReadInFlight||self.packageDownload||
       self.running||self.paused||self.scriptInFlight||self.extensionLoading||!self.libraryURL||!TDOrigin(self.web.URL).length)return NO;
    if([kind isEqual:@"script"])return self.scriptLibrary.count<12;
    return [kind isEqual:@"extension"]&&self.extensionController&&self.extensionLibrary.count<12;
}
- (void)showURLImport:(NSString *)kind {
    if(![self canImportPackage:kind]||[self activeBrowserModal])return;
    BOOL script=[kind isEqual:@"script"];WKWebView *tab=self.web;NSUInteger epoch=self.documentEpoch;NSString *origin=TDOrigin(tab.URL);
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:script?[self label:@"Nhập Userscript từ URL" en:@"Import userscript from URL"]:[self label:@"Nhập Extension từ URL" en:@"Import extension from URL"]
        message:[NSString stringWithFormat:@"%@\n%@",[self label:@"Dán liên kết tải tệp trực tiếp. HTTP sẽ được chuyển sang HTTPS. Tiện ích được bật sau khi nhập; mã tương thích tự chạy từ lần tải trang tiếp theo." en:@"Paste a direct download URL. HTTP is upgraded to HTTPS. Imported add-ons are enabled; compatible code runs on the next page load."],origin] preferredStyle:UIAlertControllerStyleAlert];
    [alert addTextFieldWithConfigurationHandler:^(UITextField *field){
        field.placeholder=script?@"https://example.com/script.user.js":@"https://example.com/extension.zip";
        field.keyboardType=UIKeyboardTypeURL;field.autocorrectionType=UITextAutocorrectionTypeNo;field.autocapitalizationType=UITextAutocapitalizationTypeNone;field.clearButtonMode=UITextFieldViewModeWhileEditing;
    }];
    __weak typeof(self) weakSelf=self;__weak UIAlertController *weakAlert=alert;
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Tải và nhập" en:@"Download and import"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;TDPrivateBrowser *o=weakSelf;
        NSString *raw=[weakAlert.textFields.firstObject.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        NSURL *url=TDPackageHTTPS(raw);
        if(!url){[o notice:[o label:@"Liên kết tải tệp không hợp lệ. Hãy dùng URL HTTP hoặc HTTPS trực tiếp, không kèm thông tin đăng nhập hoặc fragment." en:@"Invalid download link. Use a direct HTTP or HTTPS URL without credentials or a fragment."]];return;}
        [o afterSheet:^{[weakSelf beginURLImport:url kind:kind tab:tab epoch:epoch origin:origin];}];
    }]];
    [self presentBrowserModal:alert];
}
- (void)beginURLImport:(NSURL *)url kind:(NSString *)kind tab:(WKWebView *)tab epoch:(NSUInteger)epoch origin:(NSString *)origin {
    if(![self canImportPackage:kind]||[self activeBrowserModal]||self.web!=tab||self.documentEpoch!=epoch||![origin isEqual:TDOrigin(tab.URL)])return;
    [self.tabSync invalidateControlCapture];[self cancelSavedHomePreload];
    TDPackageDownload *download=[TDPackageDownload new];self.packageDownload=download;
    UIAlertController *progress=[UIAlertController alertControllerWithTitle:[self label:@"Đang tải tiện ích…" en:@"Downloading package…"]
        message:url.host preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf=self;__weak TDPackageDownload *weakDownload=download;
    [progress addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy tải" en:@"Cancel download"] style:UIAlertActionStyleCancel handler:^(UIAlertAction *a){
        (void)a;[weakSelf cancelURLImport];[weakSelf notice:[weakSelf label:@"Đã hủy tải" en:@"Download canceled"]];
    }]];
    self.packageProgress=progress;[self presentBrowserModal:progress];
    if(self.browserModal!=progress){[self cancelURLImport];return;}
    BOOL script=[kind isEqual:@"script"];
    [download start:url limit:script?262144:8*1024*1024 completion:^(NSData *data,NSString *name,NSString *reason){
        TDPrivateBrowser *o=weakSelf;if(!o||!weakDownload||o.packageDownload!=weakDownload)return;
        UIAlertController *modal=o.packageProgress;o.packageProgress=nil;o.packageDownload=nil;
        void (^finish)(void)=^{
            TDPrivateBrowser *owner=weakSelf;
            if(!owner||![owner canImportPackage:kind]||owner.web!=tab||owner.documentEpoch!=epoch||![origin isEqual:TDOrigin(tab.URL)])return;

            if(!data){
                NSString *message=[reason isEqual:@"size"]?[owner label:@"Tệp vượt dung lượng cho phép." en:@"Package exceeds size limit."]:
                    [reason isEqual:@"redirect"]?[owner label:@"Máy chủ chuyển hướng không an toàn hoặc quá nhiều lần. Chỉ cho phép HTTPS." en:@"Unsafe or excessive redirects. Only HTTPS is allowed."]:
                    [reason isEqual:@"response"]?[owner label:@"Liên kết không trả về tệp tải trực tiếp (HTTP lỗi hoặc trang HTML)." en:@"The URL did not return a direct file (HTTP error or HTML page)."]:
                    [reason isEqual:@"tls"]?[owner label:@"Không xác minh được chứng chỉ HTTPS của máy chủ." en:@"Could not verify the server HTTPS certificate."]:
                    [reason isEqual:@"dns"]?[owner label:@"Không tìm thấy tên miền máy chủ tải tệp." en:@"Could not resolve the download host."]:
                    [reason isEqual:@"timeout"]?[owner label:@"Tải tệp quá thời gian chờ." en:@"File download timed out."]:
                    [reason isEqual:@"connect"]?[owner label:@"Không kết nối được máy chủ qua HTTPS. Nếu máy chủ chỉ hỗ trợ HTTP, hãy lấy tệp từ nguồn tin cậy và nhập từ Tệp." en:@"Could not connect over HTTPS. If the host only supports HTTP, obtain the file from a trusted source and import from Files."]:
                    [owner label:@"Không tải được tệp qua HTTPS. Kiểm tra URL hoặc kết nối." en:@"HTTPS download failed. Check the URL or connection."];
                [owner notice:message];return;
            }
            if(script)[owner saveImportedScript:data name:name.length?name:url.lastPathComponent origin:origin];
            else [owner importExtensionData:data origin:origin];

        };
        if(modal.presentingViewController||modal.isBeingPresented)[modal dismissViewControllerAnimated:YES completion:finish];else finish();
    }];
}
- (void)cancelURLImport {
    [self.packageDownload cancel];self.packageDownload=nil;
    UIAlertController *modal=self.packageProgress;self.packageProgress=nil;
    if(modal.presentingViewController&&!modal.isBeingDismissed)[modal dismissViewControllerAnimated:NO completion:nil];
}
- (void)pickImport:(NSString *)kind {
    [self pickImport:kind folder:NO];
}
- (void)pickImport:(NSString *)kind folder:(BOOL)folder {
    if(![self canImportPackage:kind]||[self activeBrowserModal])return;
    BOOL script=[kind isEqual:@"script"];
    if(script&&folder)return;
    [self.tabSync invalidateControlCapture];self.importKind=kind;self.importOrigin=TDOrigin(self.web.URL);self.fileImportTab=self.web;
    // Files from third-party providers may support copying but not open-in-place.
    // Separate archive copy mode from folder open mode. Validate the actual bytes later.
    NSMutableArray<UTType *> *types=[NSMutableArray array];
    if(folder)[types addObject:UTTypeFolder];
    else if(script)[types addObject:UTTypeData];
    else {
        [types addObject:UTTypeZIP];
        UTType *crx=[UTType typeWithFilenameExtension:@"crx" conformingToType:UTTypeData];
        if(crx)[types addObject:crx];
        [types addObject:UTTypeData]; // Providers can expose archives with a generic UTI.
    }
    UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types asCopy:!folder];
    picker.allowsMultipleSelection=NO;picker.delegate=self;self.importPicker=picker;
    [self presentBrowserModal:picker];
    if(self.browserModal!=picker)[self cancelFileImport];
}
- (void)cancelFileImport {
    self.fileReadGeneration++;
    [self.fileReadCoordinator cancel];
    // A worker retains the security scope until coordination actually returns.
    // Keep the busy flag until that worker finishes, even after UI cancellation.
    UIAlertController *progress=self.fileReadProgress;self.fileReadProgress=nil;
    if(progress.presentingViewController&&!progress.isBeingDismissed)[progress dismissViewControllerAnimated:NO completion:nil];
    if(self.pendingImportScope)[self.pendingImportURL stopAccessingSecurityScopedResource];
    self.pendingImportScope=NO;self.pendingImportReady=NO;self.pendingImportURL=nil;
    UIDocumentPickerViewController *picker=self.importPicker;
    picker.delegate=nil;self.importPicker=nil;self.importKind=nil;self.importOrigin=nil;self.fileImportTab=nil;
    if(picker.presentingViewController&&!picker.isBeingDismissed)[picker dismissViewControllerAnimated:NO completion:nil];
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    if(controller==self.importPicker)[self cancelFileImport];
}
static NSData *TDReadSmallFile(NSURL *url,NSUInteger limit) {
    if(!url.isFileURL)return nil;
    NSNumber *regular=nil,*size=nil,*link=nil;
    if(![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:NULL]||!regular.boolValue||
        ![url getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:NULL]||link.boolValue||
        ![url getResourceValue:&size forKey:NSURLFileSizeKey error:NULL]||size.unsignedLongLongValue>limit)return nil;
    NSFileHandle *handle=[NSFileHandle fileHandleForReadingFromURL:url error:NULL];
    if(!handle)return nil;
    NSData *data=[handle readDataUpToLength:limit+1 error:NULL];[handle closeFile];
    return data.length<=limit?data:nil;
}
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    if(controller!=self.importPicker||self.closed)return;
    NSURL *url=urls.firstObject;
    if(!url.isFileURL){[self cancelFileImport];[self notice:[self label:@"Không nhận được tệp từ Files." en:@"No file received from Files."]];return;}
    // The Files provider may deliver its callback before UIApplication becomes active.
    // Keep the selection and security scope until the browser is active again.
    self.pendingImportURL=url;self.pendingImportReady=NO;self.pendingImportScope=[url startAccessingSecurityScopedResource];
    self.importPicker.delegate=nil;self.importPicker=nil;
    __weak typeof(self) weakSelf=self;
    void (^ready)(void)=^{TDPrivateBrowser *o=weakSelf;if(o.pendingImportURL!=url)return;o.pendingImportReady=YES;[o completeFileImport];};
    if(controller.presentingViewController&&!controller.isBeingDismissed){
        [controller dismissViewControllerAnimated:YES completion:ready];
    }else if(controller.isBeingDismissed&&controller.transitionCoordinator){
        BOOL registered=[controller.transitionCoordinator animateAlongsideTransition:nil completion:^(id<UIViewControllerTransitionCoordinatorContext> context){(void)context;ready();}];
        if(!registered)dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),ready);
    }else dispatch_async(dispatch_get_main_queue(),ready);
}
- (void)completeFileImport {
    if(!self.pendingImportURL||!self.pendingImportReady||self.foregroundInactive||UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
    NSURL *url=self.pendingImportURL;NSString *kind=self.importKind,*origin=self.importOrigin;WKWebView *tab=self.fileImportTab;
    BOOL scoped=self.pendingImportScope;
    self.pendingImportURL=nil;self.pendingImportScope=NO;self.pendingImportReady=NO;self.importKind=nil;self.importOrigin=nil;self.fileImportTab=nil;
    if(self.closed||!self.regionVisible||self.clearingBrowserData||self.running||self.paused||self.scriptInFlight||self.extensionLoading||
       !tab||self.web!=tab||![origin isEqualToString:TDOrigin(tab.URL)]){
        if(scoped)[url stopAccessingSecurityScopedResource];
        [self notice:[self label:@"Đã đổi trang hoặc trình duyệt đang bận. Hãy nhập lại tệp." en:@"Page changed or browser busy. Import the file again."]];return;
    }
    [self.tabSync invalidateControlCapture];[self cancelSavedHomePreload];
    self.fileReadInFlight=YES;NSUInteger generation=++self.fileReadGeneration,epoch=self.documentEpoch;
    NSFileCoordinator *coordinator=[[NSFileCoordinator alloc] initWithFilePresenter:nil];self.fileReadCoordinator=coordinator;
    UIAlertController *progress=[UIAlertController alertControllerWithTitle:[self label:@"Đang đọc tệp…" en:@"Reading file…"] message:[self label:@"Đang lấy dữ liệu từ Files." en:@"Reading from Files."] preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf=self;
    [progress addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:^(UIAlertAction *a){(void)a;[weakSelf cancelFileImport];}]];
    self.fileReadProgress=progress;[self presentBrowserModal:progress];
    // Perform only filesystem work on the worker, never touch WebKit or UIKit.
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
        @autoreleasepool {
            __block NSData *scriptData=nil;__block NSDictionary *files=nil;__block NSString *failure=nil;
            NSError *error=nil;
            [coordinator coordinateReadingItemAtURL:url options:0 error:&error byAccessor:^(NSURL *readURL){
                NSNumber *directory=nil,*link=nil;
                if(![readURL getResourceValue:&directory forKey:NSURLIsDirectoryKey error:NULL]||
                   ![readURL getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:NULL]||link.boolValue){failure=@"read";return;}
                NSString *suffix=url.pathExtension.lowercaseString;
                if([kind isEqual:@"script"]){
                    if(directory.boolValue||![suffix isEqual:@"js"]){failure=@"js";return;}
                    scriptData=TDReadSmallFile(readURL,262144);if(!scriptData.length)failure=@"read";return;
                }
                if(![kind isEqual:@"extension"]){failure=@"read";return;}
                if(directory.boolValue){
                    NSData *manifest=TDReadSmallFile([readURL URLByAppendingPathComponent:@"manifest.json"],32768);
                    id object=manifest?[NSJSONSerialization JSONObjectWithData:manifest options:0 error:NULL]:nil;
                    if(![object isKindOfClass:NSDictionary.class]){failure=@"package";return;}
                    id rows=object[@"content_scripts"];
                    if(![rows isKindOfClass:NSArray.class]||[rows count]!=1||![[rows firstObject] isKindOfClass:NSDictionary.class]){failure=@"package";return;}
                    NSDictionary *row=[rows firstObject];NSMutableDictionary *snapshot=[NSMutableDictionary dictionaryWithObject:manifest forKey:@"manifest.json"];
                    for(NSString *key in @[@"js",@"css"]){
                        id names=row[key];if(!names)continue;
                        if(![names isKindOfClass:NSArray.class]||[names count]>5){failure=@"package";return;}
                        for(id file in names){
                            if(![file isKindOfClass:NSString.class]||![file length]||[file length]>100||![file isEqual:[file lastPathComponent]]||[file hasPrefix:@"."]||
                               [file rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ."] invertedSet]].location!=NSNotFound){failure=@"package";return;}
                            NSData *data=TDReadSmallFile([readURL URLByAppendingPathComponent:file],65536);
                            if(!data.length){failure=@"read";return;}snapshot[file]=data;
                        }
                    }
                    files=[snapshot copy];return;
                }
                if(![@[@"zip",@"crx"] containsObject:suffix]){failure=@"extension";return;}
                NSData *archive=TDReadSmallFile(readURL,8*1024*1024);
                files=archive.length?TDUnpackBrowserArchive(archive):nil;if(!files)failure=@"package";
            }];
            if(error)failure=@"read";
            if(scoped)[url stopAccessingSecurityScopedResource];
            dispatch_async(dispatch_get_main_queue(),^{
                TDPrivateBrowser *o=weakSelf;if(!o)return;
                if(o.fileReadCoordinator!=coordinator)return;
                o.fileReadCoordinator=nil;o.fileReadInFlight=NO;
                UIAlertController *modal=o.fileReadProgress;o.fileReadProgress=nil;
                void (^finish)(void)=^{
                    TDPrivateBrowser *owner=weakSelf;
                    if(!owner||owner.fileReadGeneration!=generation||owner.closed||!owner.regionVisible||owner.foregroundInactive||
                       owner.clearingBrowserData||owner.running||owner.paused||owner.scriptInFlight||owner.extensionLoading||
                       owner.web!=tab||owner.documentEpoch!=epoch||![origin isEqual:TDOrigin(tab.URL)])return;

                    if(failure){
                        NSString *message=[failure isEqual:@"js"]?[owner label:@"Hãy chọn tệp .js hoặc .user.js." en:@"Select a .js or .user.js file."]:
                            [failure isEqual:@"extension"]?[owner label:@"Hãy chọn tệp .zip, .crx hoặc thư mục Extension." en:@"Select a .zip, .crx or extension folder."]:
                            [failure isEqual:@"package"]?[owner label:@"Gói Extension không hợp lệ hoặc không tương thích." en:@"Invalid or unsupported extension package."]:
                            [owner label:@"Không đọc được tệp từ Files. Hãy tải tệp về thiết bị rồi thử lại." en:@"Could not read from Files. Download the file locally and try again."];
                        [owner notice:message];
                    }else if([kind isEqual:@"script"])[owner saveImportedScript:scriptData name:url.lastPathComponent origin:origin];
                    else if(files)[owner importExtensionManifest:files[@"manifest.json"] readFile:^NSData *(NSString *file){return files[file];} origin:origin];

                };
                if(modal.presentingViewController&&!modal.isBeingDismissed)[modal dismissViewControllerAnimated:YES completion:finish];else finish();
            });
        }
    });
}
- (void)saveImportedScript:(NSData *)data name:(NSString *)name origin:(NSString *)origin {
    NSString *source=data.length<=262144&&data.length?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
    NSString *trim=[source stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    // Reject HTML landing/error pages even if the server supplies a misleading MIME type.
    unichar zero=0;NSString *nul=[NSString stringWithCharacters:&zero length:1];
    if(!trim.length||[trim hasPrefix:@"<"]||[source rangeOfString:nul].location!=NSNotFound||
       self.scriptLibrary.count>=12||![origin isEqual:TDOrigin(self.web.URL)]){
        [self notice:[self label:@"File JS không hợp lệ hoặc thư viện đầy (256 KB, 12 script)." en:@"Invalid JS or library full (256 KB, 12 scripts)."]];return;
    }
    NSDictionary *metadata=TDMetadata(source);NSString *title=metadata[@"name"]?:name;
    if(!title.length)title=@"Userscript";if(title.length>80)title=[title substringToIndex:80];
    NSMutableDictionary *record=[@{@"id":NSUUID.UUID.UUIDString,@"name":title,@"source":source,@"origin":origin,@"enabled":@YES} mutableCopy];
    record[@"automatic"]=@([self scriptSupportsAutomaticRun:record]);
    [self.scriptLibrary addObject:record];
    if(![self saveLibrary]){[self.scriptLibrary removeLastObject];[self notice:[self label:@"Không lưu được script" en:@"Could not save script"]];}
    else [self notice:[record[@"automatic"] boolValue]?[self label:@"Đã nhập và bật Userscript. Tải lại trang để tự chạy." en:@"Userscript imported and enabled. Reload to run automatically."]:[self label:@"Đã nhập và bật Userscript. Chỉ hỗ trợ chạy thủ công." en:@"Userscript imported and enabled. Manual execution only."]];
}
- (BOOL)scriptSupportsAutomaticRun:(NSDictionary *)record {
    NSDictionary *meta=TDMetadata(record[@"source"]);
    // Unsupported grants and network grants cannot be queued automatically.
    if(TDUnsupportedScriptGrants(meta).count||TDHasNetworkGrant(meta))return NO;
    // Metadata may narrow but never enlarge the separately approved origin.
    if(!TDMetadataRulesValid(meta)||!TDHTTPS(record[@"origin"]))return NO;
    if([meta[@"require"] count]||[meta[@"resource"] count]||[meta[@"connect"] count])return NO;
    if([record[@"extensionManifest"] count])return [record[@"automaticEligible"] isEqual:@YES];
    NSString *timing=meta[@"run-at"];
    if(timing.length&&![@[@"document-end",@"document-idle"] containsObject:timing])return NO;
    // Keep auto opt-in conservative: a declared positive rule is required.
    return [meta[@"match"] count]>0||[meta[@"include"] count]>0;
}
- (void)queueAutomaticScriptsForWeb:(WKWebView *)web {
    self.autoScriptQueue=nil;
    if([self.pageFailures objectForKey:web]||web!=self.web||self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.tabSync.isActive||self.tabOverview||
       self.importPicker||self.pendingImportURL||self.fileReadInFlight||self.packageDownload||self.extensionLoading||self.scriptInFlight||self.running||self.paused||self.address.isFirstResponder||[self activeBrowserModal]||
       UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
    self.autoScriptEpoch=self.documentEpoch;
    self.autoScriptQueue=[NSMutableArray array];
    for(NSDictionary *record in self.scriptLibrary){
        if([record[@"enabled"] boolValue]&&[record[@"automatic"] boolValue]&&
           TDRecordAllowsURL(record,web.URL)&&[self scriptSupportsAutomaticRun:record])
            [self.autoScriptQueue addObject:record[@"id"]];
    }
    [self runNextAutomaticScript];
}
- (void)runNextAutomaticScript {
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.tabSync.isActive||self.tabOverview||
       self.importPicker||self.pendingImportURL||self.fileReadInFlight||self.packageDownload||self.extensionLoading||self.scriptInFlight||self.running||self.paused||self.web.loading||self.address.isFirstResponder||
       self.documentEpoch!=self.autoScriptEpoch||[self activeBrowserModal]||
       UIApplication.sharedApplication.applicationState!=UIApplicationStateActive){self.autoScriptQueue=nil;return;}
    while(self.autoScriptQueue.count){
        NSString *identifier=self.autoScriptQueue.firstObject;[self.autoScriptQueue removeObjectAtIndex:0];
        for(NSDictionary *record in self.scriptLibrary){
            if([record[@"id"] isEqual:identifier]&&[record[@"enabled"] boolValue]&&[record[@"automatic"] boolValue]&&
               TDRecordAllowsURL(record,self.web.URL)&&[self scriptSupportsAutomaticRun:record]){
                [self executeScriptRecord:record web:self.web epoch:self.autoScriptEpoch automatic:YES];
                return;
            }
        }
    }
}
- (void)confirmScript {
    if([self.pageFailures objectForKey:self.web]||self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.extensionLoading||self.running||self.paused||self.scriptInFlight||self.web.loading||!self.scriptSource.length||
       ![self.scriptOrigin isEqualToString:TDOrigin(self.web.URL)])return;
    NSDictionary *record=nil;
    for(NSDictionary *item in self.scriptLibrary)if([item[@"id"] isEqual:self.scriptID]){record=item;break;}
    if(!record||![record[@"enabled"] boolValue]||![record[@"source"] isEqual:self.scriptSource])return;
    if(!TDRecordAllowsURL(record,self.web.URL)){[self notice:[self label:@"URL hiện tại không khớp quy tắc của Userscript." en:@"Current URL does not match userscript rules."]];return;}
    WKWebView *tab=self.web;NSUInteger epoch=self.documentEpoch;
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:[self label:@"Chạy Userscript?" en:@"Run Userscript?"]
        message:[NSString stringWithFormat:@"%@\n%@\n%@",self.scriptName,self.scriptOrigin,[self label:@"Chỉ chạy mã đã kiểm tra trên trang được phép. API mạng dùng HTTPS và CORS của WebKit, không gửi cookie." en:@"Only run reviewed code on authorized sites. Network APIs use WebKit HTTPS and CORS without cookies."]] preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    __weak typeof(self) weakSelf=self;
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Chạy một lần" en:@"Run once"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        (void)a;[weakSelf executeScriptRecord:record web:tab epoch:epoch automatic:NO];
    }]];
    [self presentBrowserModal:alert];
}
- (void)executeScriptRecord:(NSDictionary *)record web:(WKWebView *)tab epoch:(NSUInteger)epoch automatic:(BOOL)automatic {
    TDPrivateBrowser *o=self;
    if(o.closed||!o.regionVisible||o.foregroundInactive||o.clearingBrowserData||o.extensionLoading||o.running||o.paused||o.scriptInFlight||
       o.web!=tab||tab.loading||o.documentEpoch!=epoch||![record[@"origin"] isEqualToString:TDOrigin(tab.URL)]||
       ![o.scriptLibrary containsObject:record]||![record[@"enabled"] boolValue]||
       ![[NSUUID alloc] initWithUUIDString:record[@"id"]]||UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
    if(!TDRecordAllowsURL(record,tab.URL))return;
    if(automatic&&(![record[@"automatic"] boolValue]||![o scriptSupportsAutomaticRun:record]))return;
    NSString *source=record[@"source"],*origin=record[@"origin"];
    NSDictionary *meta=TDMetadata(source);NSArray *grants=meta[@"grant"]?:@[];
    NSSet *supported=TDSupportedScriptGrants();
    for(NSString *grant in grants)if(![supported containsObject:grant]){
        [self notice:[NSString stringWithFormat:@"%@: %@",[self label:@"API chưa hỗ trợ" en:@"Unsupported API"],grant]];return;
    }
    BOOL network=[grants containsObject:@"GM_xmlhttpRequest"]||[grants containsObject:@"GM.xmlHttpRequest"];
    if([meta[@"require"] count]||[meta[@"resource"] count]||([meta[@"connect"] count]&&!network)){
        [self notice:[self label:@"Script yêu cầu tài nguyên/quyền mạng chưa hỗ trợ." en:@"Script requests unsupported resources/network privileges."]];return;
    }
    __weak typeof(self) weakSelf=self;
        [o.tabSync invalidateControlCapture];
        o.scriptInFlight=YES;o.executingScriptWeb=tab;o.executingScriptID=record[@"id"];NSUInteger token=++o.scriptRunToken;
        o.executingScriptCooperative=[meta[@"teledrive-pause"] isEqual:@"cooperative"];o.scriptPauseRequested=NO;o.scriptPauseChanging=NO;o.scriptCheckpointPaused=NO;o.scriptCheckpointPolling=NO;
        NSDictionary *stored=[record[@"values"] isKindOfClass:NSDictionary.class]?record[@"values"]:@{};
        NSData *storedJSON=[NSJSONSerialization dataWithJSONObject:stored options:0 error:NULL];
        if(!storedJSON||storedJSON.length>32768)stored=@{};
        NSDictionary *manifest=[record[@"extensionManifest"] isKindOfClass:NSDictionary.class]?record[@"extensionManifest"]:@{};
        // The script executes only on this foreground document. No host message handlers.
        NSString *body=TDUserscriptBody(source);
        NSString *world=[@"TeleDriveScript-" stringByAppendingString:record[@"id"]];
        [tab callAsyncJavaScript:body arguments:@{@"initial":stored,@"meta":meta,@"grants":grants,@"isExtension":@(manifest.count>0),@"manifest":manifest,@"cooperative":@(o.executingScriptCooperative),@"runToken":[NSString stringWithFormat:@"%lu",(unsigned long)token]}
            inFrame:nil inContentWorld:[WKContentWorld worldWithName:world] completionHandler:^(id result,NSError *error){
                TDPrivateBrowser *owner=weakSelf;
                if(!owner||owner.closed||owner.scriptRunToken!=token)return;
                owner.scriptInFlight=NO;owner.executingScriptWeb=nil;owner.executingScriptID=nil;owner.executingScriptCooperative=NO;owner.scriptPauseRequested=NO;owner.scriptPauseChanging=NO;owner.scriptCheckpointPaused=NO;owner.scriptCheckpointPolling=NO;
                if(!owner.regionVisible||owner.foregroundInactive||owner.web!=tab||owner.documentEpoch!=epoch||![origin isEqualToString:TDOrigin(tab.URL)]||![owner.scriptLibrary containsObject:record])return;
                NSData *data=[result isKindOfClass:NSString.class]?[result dataUsingEncoding:NSUTF8StringEncoding]:nil;
                id value=data.length<=65536&&data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
                if(error||![value isKindOfClass:NSDictionary.class]||![value[@"values"] isKindOfClass:NSDictionary.class]||![value[@"logs"] isKindOfClass:NSArray.class]){
                    [owner notice:[owner label:@"Script lỗi hoặc kết quả không hợp lệ" en:@"Script failed or invalid result"]];return;
                }
                NSData *encoded=[NSJSONSerialization dataWithJSONObject:value[@"values"] options:0 error:NULL];
                if(!encoded||encoded.length>32768){[owner notice:[owner label:@"Vượt dung lượng dữ liệu script" en:@"Script data quota exceeded"]];return;}
                NSMutableArray *logs=[NSMutableArray array];
                for(id line in value[@"logs"]){if(logs.count>=20)break;if([line isKindOfClass:NSString.class])[logs addObject:[line length]>240?[line substringToIndex:240]:line];}
                owner.scriptLogs[record[@"id"]]=logs;
                NSUInteger index=[owner.scriptLibrary indexOfObject:record];if(index==NSNotFound)return;
                NSMutableDictionary *updated=[record mutableCopy];updated[@"values"]=value[@"values"];owner.scriptLibrary[index]=updated;
                if(![owner saveLibrary]){owner.scriptLibrary[index]=record;[owner notice:[owner label:@"Script chạy xong, nhưng không lưu được dữ liệu." en:@"Script finished, but storage write failed."]];}
                else { if(automatic)[owner runNextAutomaticScript];else [owner notice:[owner label:@"Script hoàn tất" en:@"Script finished"]]; }
            }];
        // Running status is displayed in the script manager; no blocking popup.
}

- (BOOL)removeExtension {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        if(self.extensionContext){
            WKWebExtensionContext *context=self.extensionContext;
            for(WKWebExtensionMatchPattern *pattern in context.webExtension.allRequestedMatchPatterns)
                [context setPermissionStatus:WKWebExtensionContextPermissionStatusDeniedExplicitly forMatchPattern:pattern];
            BOOL unloaded=[(WKWebExtensionController *)self.extensionController unloadExtensionContext:context error:NULL];
            if(!unloaded&&!self.closed)return NO;
        }
    }
#endif
    self.extensionContext=nil;self.extensionName=nil;self.activeExtensionID=nil;
    if(self.extensionDirectory)[NSFileManager.defaultManager removeItemAtURL:self.extensionDirectory error:NULL];
    self.extensionDirectory=nil;
    return YES;
}
- (void)importCSSFolder:(NSURL *)folder origin:(NSString *)origin {
    NSNumber *dir=nil,*link=nil;
    if(![folder getResourceValue:&dir forKey:NSURLIsDirectoryKey error:NULL]||!dir.boolValue||
       ![folder getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:NULL]||link.boolValue){[self notice:[self label:@"Không đọc được thư mục Extension." en:@"Could not read extension folder."]];return;}
    NSData *manifest=TDReadSmallFile([folder URLByAppendingPathComponent:@"manifest.json"],32768);
    [self importExtensionManifest:manifest readFile:^NSData *(NSString *file){
        return TDReadSmallFile([folder URLByAppendingPathComponent:file],65536);
    } origin:origin];
}
- (void)importExtensionArchive:(NSURL *)url origin:(NSString *)origin {
    NSString *suffix=url.pathExtension.lowercaseString;
    if(![@[@"zip",@"crx"] containsObject:suffix]){
        [self notice:[self label:@"Chọn file ZIP hoặc CRX." en:@"Choose a ZIP or CRX file."]];return;
    }
    [self importExtensionData:TDReadSmallFile(url,8*1024*1024) origin:origin];
}
- (void)importExtensionData:(NSData *)archive origin:(NSString *)origin {
    NSDictionary *files=archive.length&&archive.length<=8*1024*1024?TDUnpackBrowserArchive(archive):nil;
    if(!files){
        [self notice:[self label:@"Gói lỗi hoặc vượt giới hạn (8 MB)." en:@"Invalid or oversized package (8 MB)."]];return;
    }
    NSData *manifest=files[@"manifest.json"];
    if(!manifest||manifest.length>32768){
        [self notice:[self label:@"Thiếu manifest.json ở thư mục gốc." en:@"Missing root manifest.json."]];return;
    }
    [self importExtensionManifest:manifest readFile:^NSData *(NSString *file){return files[file];} origin:origin];
}
- (void)importExtensionManifest:(NSData *)manifestData readFile:(NSData *(^)(NSString *))readFile origin:(NSString *)origin {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        if(!self.extensionController||self.extensionLoading||self.extensionLibrary.count>=12||
           ![origin isEqualToString:TDOrigin(self.web.URL)]){[self notice:[self label:@"Không thể nhập Extension lúc này hoặc thư viện đã đầy." en:@"Cannot import extension now or library is full."]];return;}
        NSURL *page=self.web.URL;
        if(!page.host.length||(page.port&&page.port.integerValue!=443)){[self notice:[self label:@"Extension cần website HTTPS dùng cổng mặc định." en:@"Extension requires an HTTPS site on the default port."]];return;}
        NSString *match=[NSString stringWithFormat:@"https://%@/*",page.host.lowercaseString];
        id manifest=manifestData?[NSJSONSerialization JSONObjectWithData:manifestData options:0 error:NULL]:nil;
        if([manifest isKindOfClass:NSDictionary.class]){
            NSDictionary *m=manifest;
            NSArray *permissions=[m[@"permissions"] isKindOfClass:NSArray.class]?m[@"permissions"]:@[];
            if(m[@"background"]||[permissions containsObject:@"userScripts"]||[permissions containsObject:@"scripting"]){
                [self notice:[self label:@"Extension này cần môi trường chạy nền hoặc API quản lý script của trình duyệt. TeleDrive hiện chỉ hỗ trợ Extension CSS và JavaScript nội dung giới hạn. Bạn có thể nhập trực tiếp tệp .user.js." en:@"This extension needs a background runtime or browser script-management APIs. TeleDrive currently supports CSS and limited content JavaScript extensions. Import a .user.js file directly instead."]];return;
            }
        }
        // A plain content-JS package can be imported as an explicitly reviewed manual userscript.
        // Do not enable background workers, automatic injection or privileged extension APIs.
        if([self offerManualContentPackage:manifest readFile:readFile origin:origin match:match])return;
        // Native installation is still restricted to the CSS-only subset.
        NSSet *allowed=[NSSet setWithArray:@[@"manifest_version",@"name",@"version",@"description",@"content_scripts"]];
        BOOL valid=[manifest isKindOfClass:NSDictionary.class];
        if(valid)for(NSString *key in [manifest allKeys])if(![allowed containsObject:key])valid=NO;
        id name=valid?manifest[@"name"]:nil,version=valid?manifest[@"version"]:nil,rows=valid?manifest[@"content_scripts"]:nil;
        valid=valid&&[manifest[@"manifest_version"] isEqual:@3]&&[name isKindOfClass:NSString.class]&&[name length]>0&&[name length]<=80&&
            [version isKindOfClass:NSString.class]&&[version length]<=32&&[rows isKindOfClass:NSArray.class]&&[rows count]==1;
        id row=valid?[rows firstObject]:nil;
        valid=valid&&[row isKindOfClass:NSDictionary.class];
        if(valid)for(NSString *key in [row allKeys])if(![@[@"matches",@"css"] containsObject:key])valid=NO;
        id css=valid?row[@"css"]:nil;
        valid=valid&&[row[@"matches"] isEqual:@[match]]&&[css isKindOfClass:NSArray.class]&&[css count]>=1&&[css count]<=5;
        NSMutableDictionary<NSString *,NSData *> *resources=[NSMutableDictionary dictionary];
        if(valid)for(id file in css){
            if(![file isKindOfClass:NSString.class]||[file length]>100||
                ![file isEqual:[file lastPathComponent]]||![file hasSuffix:@".css"]||[file hasPrefix:@"."]||
                [file rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ."] invertedSet]].location!=NSNotFound){valid=NO;break;}
            NSData *data=readFile(file);
            if(data.length>65536){valid=NO;break;}
            NSString *style=data?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
            if(!style.length){valid=NO;break;}
            resources[file]=data;
        }
        if(!valid){[self notice:[self label:@"Gói không tương thích: cần CSS MV3 hoặc JS đơn giản để nhập thủ công; không hỗ trợ quyền nền/API Chrome." en:@"Unsupported package: requires MV3 CSS or standalone JS for manual import; no background/Chrome APIs."]];return;}
        NSDictionary *clean=@{@"manifest_version":@3,@"name":name,@"version":version,@"description":@"TeleDrive imported CSS extension",@"content_scripts":@[@{@"matches":@[match],@"css":[css copy]}]};
        NSMutableDictionary *styles=[NSMutableDictionary dictionary];
        for(NSString *file in resources)styles[file]=[resources[file] base64EncodedStringWithOptions:0];
        NSDictionary *record=@{@"id":NSUUID.UUID.UUIDString,@"name":name,@"origin":origin,@"enabled":@NO,@"manifest":clean,@"styles":styles};
        [self.extensionLibrary addObject:record];
        if(![self saveLibrary]){[self.extensionLibrary removeLastObject];[self notice:[self label:@"Không lưu được extension" en:@"Could not save extension"]];}
        else [self activateExtension:record replacingActive:YES];
        return;
    }
#endif
    [self notice:[self label:@"Cần iOS và SDK 18.4 trở lên." en:@"Requires iOS and SDK 18.4 or later."]];
}
- (BOOL)offerManualContentPackage:(id)manifest readFile:(NSData *(^)(NSString *))readFile origin:(NSString *)origin match:(NSString *)match {
    if(![manifest isKindOfClass:NSDictionary.class]||![@[@2,@3] containsObject:manifest[@"manifest_version"]])return NO;
    id rows=manifest[@"content_scripts"];
    if(![rows isKindOfClass:NSArray.class]||[rows count]!=1)return NO;
    id row=[rows firstObject];if(![row isKindOfClass:NSDictionary.class])return NO;
    id js=row[@"js"];if(![js isKindOfClass:NSArray.class]||[js count]<1||[js count]>5)return NO;
    // Only standalone content files with no browser permissions or background runtime.
    NSSet *top=[NSSet setWithArray:@[@"manifest_version",@"name",@"version",@"description",@"content_scripts",@"permissions"]];
    for(id key in [manifest allKeys])if(![top containsObject:key])return NO;
    id permissions=manifest[@"permissions"];
    if(permissions&&(![permissions isKindOfClass:NSArray.class]||
        !([permissions count]==0||[permissions isEqual:@[@"storage"]])))return NO;
    for(id key in [row allKeys])if(![@[@"matches",@"js",@"run_at"] containsObject:key])return NO;
    if(![row[@"matches"] isEqual:@[match]]||self.scriptLibrary.count>=12)return NO;
    id name=manifest[@"name"];if(![name isKindOfClass:NSString.class]||[name length]<1||[name length]>80)return NO;
    NSMutableString *source=[NSMutableString string];
    NSUInteger total=0;
    for(id file in js){
        if(![file isKindOfClass:NSString.class]||[file length]>100||![file isEqual:[file lastPathComponent]]||
            ![file hasSuffix:@".js"]||[file hasPrefix:@"."]||
            [file rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ."] invertedSet]].location!=NSNotFound)return NO;
        NSData *data=readFile(file);
        if(!data.length||data.length>65536||total+data.length>250000)return NO;
        NSString *part=[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];if(!part.length)return NO;
        total+=data.length;
        [source appendFormat:@"\n/* file: %@ */\n%@\n;\n",file,part];
    }
    if([source lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>262144)return NO;
    // Imported content-JS packages have already passed exact-host/no-background validation.
    // Early document-start packages remain manual-only, not silently re-timed.
    id timing=row[@"run_at"];
    BOOL automaticEligible=!timing||[@[@"document_end",@"document_idle"] containsObject:timing];
    NSDictionary *record=@{@"id":NSUUID.UUID.UUIDString,@"name":name,@"source":[source copy],@"origin":origin,@"enabled":@YES,@"automatic":@(automaticEligible),@"automaticEligible":@(automaticEligible),@"extensionManifest":@{@"name":name,@"manifest_version":manifest[@"manifest_version"],@"version":[manifest[@"version"] isKindOfClass:NSString.class]?manifest[@"version"]:@"0"}};
    // File picker or URL download dismissal can still be in progress.
    __weak typeof(self) weakSelf=self;__weak WKWebView *importTab=self.web;NSUInteger importEpoch=self.documentEpoch;
    [self afterSheet:^{
        TDPrivateBrowser *o=weakSelf;
        if(!o||o.closed||!importTab||o.web!=importTab||o.documentEpoch!=importEpoch||![origin isEqualToString:TDOrigin(o.web.URL)]||o.scriptLibrary.count>=12)return;
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:[o label:@"Nhập dưới dạng Userscript?" en:@"Import as Userscript?"]
            message:[NSString stringWithFormat:@"%@\n%@\n%@",name,origin,[o label:@"Không phải Extension đầy đủ. Hỗ trợ chrome.storage.local và runtime.getManifest giới hạn. Gói tương thích sẽ tự chạy sau khi tải trang; không chạy nền." en:@"Not a full extension. Limited chrome.storage.local and runtime.getManifest. Compatible packages run after page load; no background execution."]] preferredStyle:UIAlertControllerStyleAlert];
        [alert addAction:[UIAlertAction actionWithTitle:[o label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
        [alert addAction:[UIAlertAction actionWithTitle:[o label:@"Nhập và bật" en:@"Import and enable"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
            TDPrivateBrowser *owner=weakSelf;if(!owner||owner.closed||!owner.regionVisible||owner.foregroundInactive||owner.clearingBrowserData||!importTab||owner.web!=importTab||owner.documentEpoch!=importEpoch||owner.scriptLibrary.count>=12||![origin isEqualToString:TDOrigin(owner.web.URL)])return;
            [owner.scriptLibrary addObject:record];
            if(![owner saveLibrary]){[owner.scriptLibrary removeLastObject];[owner notice:[owner label:@"Không lưu được script" en:@"Could not save script"]];}
            else [owner notice:[record[@"automatic"] boolValue]?[owner label:@"Đã nhập và bật Extension JS. Tải lại trang để tự chạy." en:@"JS extension imported and enabled. Reload to run automatically."]:[owner label:@"Đã nhập và bật Extension JS. Chỉ chạy thủ công." en:@"JS extension imported and enabled. Manual execution only."]];
        }]];
        [o presentBrowserModal:alert];
    }];
    return YES;
}
- (void)activateExtension:(NSDictionary *)record {
    [self activateExtension:record replacingActive:NO];
}
- (void)activateExtension:(NSDictionary *)record replacingActive:(BOOL)replace {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        if([self.pageFailures objectForKey:self.web]||self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.running||self.paused||self.scriptInFlight||!self.extensionController||(!replace&&self.extensionContext)||self.extensionLoading||
            ![self.extensionLibrary containsObject:record]||![record[@"origin"] isEqualToString:TDOrigin(self.web.URL)])return;
        NSString *origin=record[@"origin"],*name=record[@"name"];
        WKWebView *activationTab=self.web;NSUInteger activationEpoch=self.documentEpoch;
        WKWebExtensionContext *previousContext=self.extensionContext;
        NSURL *previousDirectory=self.extensionDirectory;
        NSString *match=[NSString stringWithFormat:@"https://%@/*",self.web.URL.host.lowercaseString];
        if(self.web.URL.port&&self.web.URL.port.integerValue!=443)return;
        // Rebuild a strictly scoped CSS-only package from saved validated records.
        id manifest=record[@"manifest"],styles=record[@"styles"];
        if(![manifest isKindOfClass:NSDictionary.class]||![styles isKindOfClass:NSDictionary.class])return;
        id rows=manifest[@"content_scripts"];if(![rows isKindOfClass:NSArray.class]||[rows count]!=1)return;
        id row=[rows firstObject];if(![row isKindOfClass:NSDictionary.class]||![row[@"matches"] isEqual:@[match]])return;
        id css=row[@"css"];if(![css isKindOfClass:NSArray.class]||[css count]<1||[css count]>5)return;
        id version=manifest[@"version"];if(![version isKindOfClass:NSString.class])return;
        NSMutableDictionary *resources=[NSMutableDictionary dictionary];
        for(id file in css){
            if(![file isKindOfClass:NSString.class]||[file length]>100||![file isEqual:[file lastPathComponent]]||
               ![file hasSuffix:@".css"]||[file hasPrefix:@"."]||
               [file rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ."] invertedSet]].location!=NSNotFound)return;
            id encoded=styles[file];if(![encoded isKindOfClass:NSString.class]||[encoded length]>90000)return;
            NSData *data=[[NSData alloc] initWithBase64EncodedString:encoded options:0];
            if(!data.length||data.length>65536||![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding])return;
            resources[file]=data;
        }
        NSDictionary *clean=@{@"manifest_version":@3,@"name":name,@"version":version,@"description":@"TeleDrive imported CSS extension",@"content_scripts":@[@{@"matches":@[match],@"css":[css copy]}]};
        self.extensionLoading=YES;
        // Keep only validated resources, never recursively copy an untrusted directory.
        NSURL *target=[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[@"td-extension-" stringByAppendingString:NSUUID.UUID.UUIDString]] isDirectory:YES];
        BOOL ok=[NSFileManager.defaultManager createDirectoryAtURL:target withIntermediateDirectories:NO attributes:nil error:NULL];
        if(ok)ok=[[NSJSONSerialization dataWithJSONObject:clean options:0 error:NULL] writeToURL:[target URLByAppendingPathComponent:@"manifest.json"] options:NSDataWritingAtomic error:NULL];
        if(ok)for(NSString *file in resources)if(![resources[file] writeToURL:[target URLByAppendingPathComponent:file] options:NSDataWritingAtomic error:NULL]){ok=NO;break;}
        if(!ok){self.extensionLoading=NO;[NSFileManager.defaultManager removeItemAtURL:target error:NULL];[self notice:[self label:@"Không nhập được extension" en:@"Extension import failed"]];return;}
        __weak typeof(self) weakSelf=self;
        [WKWebExtension extensionWithResourceBaseURL:target completionHandler:^(WKWebExtension *extension,NSError *error){
            dispatch_async(dispatch_get_main_queue(),^{
                TDPrivateBrowser *o=weakSelf;
                if(!o||o.closed||!o.regionVisible||o.foregroundInactive||o.clearingBrowserData||o.running||o.paused||o.scriptInFlight||![o.extensionLibrary containsObject:record]||error||!extension||extension.errors.count||extension.requestedPermissions.count||
                    o.web!=activationTab||o.documentEpoch!=activationEpoch||o.extensionContext!=previousContext||![origin isEqualToString:TDOrigin(o.web.URL)]){
                    if(o){o.extensionLoading=NO;if(!o.closed)[o notice:error.localizedDescription?:extension.errors.firstObject.localizedDescription?:[o label:@"Extension không hợp lệ hoặc trang đã thay đổi." en:@"Invalid extension or page changed."]];}[NSFileManager.defaultManager removeItemAtURL:target error:NULL];return;
                }
                WKWebExtensionContext *context=[[WKWebExtensionContext alloc] initForExtension:extension];
                context.hasAccessToPrivateData=YES;
                for(WKWebExtensionMatchPattern *pattern in extension.allRequestedMatchPatterns)
                    [context setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forMatchPattern:pattern];
                NSError *loadError=nil;
                if(![(WKWebExtensionController *)o.extensionController loadExtensionContext:context error:&loadError]){
                    o.extensionLoading=NO;[NSFileManager.defaultManager removeItemAtURL:target error:NULL];
                    [o notice:[o label:@"WebKit không tải được extension" en:@"WebKit could not load extension"]];return;
                }
                // Validate and load the new CSS context before retiring the prior one.
                if(previousContext&&![(WKWebExtensionController *)o.extensionController unloadExtensionContext:previousContext error:&loadError]){
                    for(WKWebExtensionMatchPattern *pattern in extension.allRequestedMatchPatterns)
                        [context setPermissionStatus:WKWebExtensionContextPermissionStatusDeniedExplicitly forMatchPattern:pattern];
                    BOOL rolledBack=[(WKWebExtensionController *)o.extensionController unloadExtensionContext:context error:NULL];
                    if(rolledBack)[NSFileManager.defaultManager removeItemAtURL:target error:NULL];
                    o.extensionLoading=NO;
                    [o notice:rolledBack?[o label:@"Không thay được Extension đang bật. Tiện ích mới đã lưu nhưng chưa bật." en:@"Could not replace active extension. New add-on saved but not enabled."]:[o label:@"Không thể hoàn tất thay Extension. Hãy đóng và mở lại trình duyệt." en:@"Extension replacement could not finish. Close and reopen the browser."]];return;
                }
                if(previousDirectory)[NSFileManager.defaultManager removeItemAtURL:previousDirectory error:NULL];
                o.extensionDirectory=target;o.extensionContext=context;o.extensionName=name;o.activeExtensionID=record[@"id"];o.extensionLoading=NO;
                [o notice:[o label:@"Đã bật Extension; tải lại trang để áp dụng." en:@"Extension enabled; reload to apply."]];
            });
        }];
        return;
    }
#endif
    [self notice:[self label:@"Cần iOS và SDK 18.4 trở lên." en:@"Requires iOS and SDK 18.4 or later."]];
}
- (void)applicationResigned:(NSNotification *)notification {
    (void)notification;
    if(self.closed)return;
    [self saveTabSession];
    self.foregroundInactive=YES;[self stopPageProgress];[self.noticeQueue removeAllObjects];
    [self cancelURLImport];
    if(self.fileReadInFlight)[self cancelFileImport];
    [self cancelSavedHomePreload];
    [self suspendTabSyncTimer];
    [self.pausedRecipes removeAllObjects];
    [self.address resignFirstResponder];[self hideAddressSuggestions];
    [self cancelPageDialog];
    // Preserve the document and data store. Cancel recipe callbacks and prevent script result
    // persistence across an inactive transition; do not auto-resume or reload.
    self.documentEpoch++;
    if(self.running||self.paused)[self stopRecipe];
    UIWindow *window=self.view.window;
    if(window&&self.regionVisible&&!self.privacyCover){
        UIView *cover=[[UIView alloc] initWithFrame:window.bounds];
        cover.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
        cover.backgroundColor=UIColor.systemBackgroundColor;
        cover.accessibilityElementsHidden=YES;
        [window addSubview:cover];self.privacyCover=cover;
    }
}
- (void)applicationBecameActive:(NSNotification *)notification {
    (void)notification;
    if(self.closed)return;
    self.foregroundInactive=NO;[self startPageProgress];[self refreshPageProgress];[self startTabSyncControlTimer];
    if(!self.clearingBrowserData&&!self.tabs.count)[self attachTabWithConfiguration:[self newTabConfiguration]];
    [self.privacyCover removeFromSuperview];self.privacyCover=nil;
    [self completeFileImport];
    // WebKit may suspend/evict the web process; retain the tab and let the user reload if needed.
    [self refreshTabs];[self refreshStatus];[self scheduleSavedHomePreload];
}
- (void)dealloc {[[NSNotificationCenter defaultCenter] removeObserver:self];}
- (void)finish:(NSString *)message {
    self.running=NO;self.paused=NO;self.waiting=NO;self.generation++;
    [self.waitTimer invalidate];self.waitTimer=nil;self.waitRemaining=0;self.recipeWeb=nil;
    self.lastTaskStatus=nil;[self refreshStatus];
    if(message.length)[self notice:message];
}
- (void)stopRecipe {
    [self finish:nil]; // Internal cancellation/navigation must remain silent.
    if(!self.closed)[self.pendingConfirmation dismissViewControllerAnimated:NO completion:nil];self.pendingConfirmation=nil;
}
- (void)closeBrowser {
    if(self.closed)return;
    [self saveTabSession];
    [self.address resignFirstResponder];[self hideAddressSuggestions];
    [self cancelSavedHomePreload];
    [self cancelURLImport];
    [self pauseTabSync];[self.tabSync reset];
    self.closed=YES;[self.noticeQueue removeAllObjects];[self stopPageProgress];self.autoScriptQueue=nil;[self cancelPageDialog];self.scriptInFlight=NO;self.scriptRunToken++;[self stopRecipe];
    [self cancelFileImport];
    [self removeExtension];self.scriptID=nil;self.scriptSource=nil;self.scriptOrigin=nil;self.scriptName=nil;[self.scriptLogs removeAllObjects];
    for(WKWebView *tab in self.tabs){[tab stopLoading];tab.navigationDelegate=nil;tab.UIDelegate=nil;[tab removeFromSuperview];}
    [self hideTabOverview];[self.tabPreviews removeAllObjects];[self.previewRequests removeAllObjects];
    [self.pageFailures removeAllObjects];[self.failedPageURLs removeAllObjects];[self refreshPageError];
    td_browser_dns_stop();
    [self stopSecureProxy];
    [self.tabs removeAllObjects];self.web=nil;self.dataStore=nil;self.processPool=nil;self.extensionController=nil;
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    if(currentBrowser==self)currentBrowser=nil;
    [self.privacyCover removeFromSuperview];self.privacyCover=nil;
    UIViewController *modal=[self activeBrowserModal];
    if(modal)[modal dismissViewControllerAnimated:NO completion:nil];
    self.browserModal=nil;
    [self willMoveToParentViewController:nil];
    [self.view removeFromSuperview];
    [self removeFromParentViewController];
    self.embeddedHost=nil;
}
- (void)stopForActiveNavigation {if(self.web==self.recipeWeb)[self stopRecipe];}
- (void)back {[self cancelSavedHomePreload];[self.address resignFirstResponder];[self hideAddressSuggestions];[self stopForActiveNavigation];if([self.pageFailures objectForKey:self.web]&&self.web.URL&&![self.web.URL.absoluteString isEqual:[self.pageFailures objectForKey:self.web][@"url"]]){[self clearPageFailure:self.web];self.address.text=self.web.URL.absoluteString;[self refreshStatus];return;}if(self.web.canGoBack){[self mirrorTabAction:TDTabSyncBack URL:nil];[self.web goBack];}}
- (void)forward {[self cancelSavedHomePreload];[self.address resignFirstResponder];[self hideAddressSuggestions];[self stopForActiveNavigation];if(self.web.canGoForward){[self mirrorTabAction:TDTabSyncForward URL:nil];[self.web goForward];}}
// FIX: A failed provisional load has no committed page for WebKit to reload.
- (void)reload {
    [self cancelSavedHomePreload];
    [self.address resignFirstResponder];[self hideAddressSuggestions];
    [self hideTabOverview];[self cancelPageDialog];[self stopForActiveNavigation];
    if(!self.web)return;
    [self.web stopLoading];
    NSURL *failedURL=[self.failedPageURLs objectForKey:self.web];
    if(failedURL)[self.web loadRequest:[NSURLRequest requestWithURL:failedURL]];
    else if([self.pageFailures objectForKey:self.web])[self goHome]; // Never replay an unknown or POST request.
    else {[self mirrorTabAction:TDTabSyncReload URL:nil];[self.web reload];}
}
// Local omnibox suggestions. No network access, page injection or speculative navigation.
- (NSArray<NSDictionary *> *)addressMatches:(NSString *)input {
    if(!self.historyEnabled)return @[];
    NSString *needle=[[input stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
    if([needle hasPrefix:@"https://"])needle=[needle substringFromIndex:8];
    else if([needle hasPrefix:@"http://"])needle=[needle substringFromIndex:7];
    NSMutableDictionary<NSString *,NSMutableDictionary *> *unique=[NSMutableDictionary dictionary];
    for(NSDictionary *entry in self.historyEntries){
        NSURL *url=TDHTTPS(entry[@"url"]);
        if(!url)continue;
        // Keep history privacy rules even if an older local entry contains URL parameters.
        NSURLComponents *parts=[NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
        parts.query=nil;parts.fragment=nil;
        NSString *raw=parts.URL.absoluteString;if(!raw.length)continue;
        NSString *plain=[raw substringFromIndex:8];
        NSString *host=parts.host.lowercaseString?:@"";
        NSString *title=entry[@"title"];
        NSStringCompareOptions options=NSCaseInsensitiveSearch|NSDiacriticInsensitiveSearch;
        BOOL hostPrefix=needle.length&&[host rangeOfString:needle options:options|NSAnchoredSearch].location!=NSNotFound;
        if(needle.length&&[host hasPrefix:@"www."])hostPrefix=hostPrefix||[[host substringFromIndex:4] rangeOfString:needle options:options|NSAnchoredSearch].location!=NSNotFound;
        BOOL urlPrefix=needle.length&&[plain rangeOfString:needle options:options|NSAnchoredSearch].location!=NSNotFound;
        BOOL titlePrefix=needle.length&&[title rangeOfString:needle options:options|NSAnchoredSearch].location!=NSNotFound;
        BOOL contains=!needle.length||[plain rangeOfString:needle options:options].location!=NSNotFound||[title rangeOfString:needle options:options].location!=NSNotFound;
        if(!contains&&!hostPrefix&&!urlPrefix&&!titlePrefix)continue;
        NSUInteger rank=hostPrefix?3:urlPrefix?2:titlePrefix?1:0;
        NSMutableDictionary *candidate=unique[raw];
        NSTimeInterval visited=[entry[@"visited"] doubleValue];
        if(!candidate){
            unique[raw]=[@{@"url":raw,@"title":title?:host,@"rank":@(rank),@"count":@1,@"visited":@(visited)} mutableCopy];
        }else{
            candidate[@"count"]=@([candidate[@"count"] unsignedIntegerValue]+1);
            if(visited>[candidate[@"visited"] doubleValue]){
                candidate[@"visited"]=@(visited);candidate[@"title"]=title?:host;
            }
            candidate[@"rank"]=@(MAX(rank,[candidate[@"rank"] unsignedIntegerValue]));
        }
    }
    NSArray *ordered=[unique.allValues sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a,NSDictionary *b){
        // On focus show recent sites; when typing prefer prefix, frequency, then recency.
        if(needle.length){
            NSComparisonResult rank=[b[@"rank"] compare:a[@"rank"]];if(rank!=NSOrderedSame)return rank;
            NSComparisonResult count=[b[@"count"] compare:a[@"count"]];if(count!=NSOrderedSame)return count;
        }
        NSComparisonResult recent=[b[@"visited"] compare:a[@"visited"]];if(recent!=NSOrderedSame)return recent;
        return [a[@"url"] compare:b[@"url"]];
    }];
    return [ordered subarrayWithRange:NSMakeRange(0,MIN((NSUInteger)6,ordered.count))];
}
- (void)hideAddressSuggestions {
    [self.addressSuggestions removeFromSuperview];self.addressSuggestions=nil;
}
- (void)addressChanged:(UITextField *)field {
    if(field!=self.address)return;
    self.addressShowingRecent=NO;
    [self updateAddressSuggestions];
}
- (void)navigateAddress:(NSURL *)url {
    if(!url||!self.web||self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData)return;
    [self cancelSavedHomePreload];
    [self hideAddressSuggestions];[self hideTabOverview];
    [self cancelPageDialog];[self stopForActiveNavigation];
    [self.address resignFirstResponder];
    self.address.text=url.absoluteString;
    [self.cyberHome removeFromSuperview];self.cyberHome=nil;
    // Start the visible tab first; followers never take priority over it.
    [self.web loadRequest:[NSURLRequest requestWithURL:url cachePolicy:NSURLRequestUseProtocolCachePolicy timeoutInterval:60]];
    [self mirrorTabAction:TDTabSyncOpen URL:url];
}
- (UIButton *)suggestionButton:(NSString *)title detail:(NSString *)detail icon:(NSString *)icon url:(NSURL *)url {
    UIButtonConfiguration *config=[UIButtonConfiguration plainButtonConfiguration];
    config.title=title;config.subtitle=detail;
    config.image=[UIImage systemImageNamed:icon];
    config.imagePadding=10;config.titlePadding=2;
    config.titleAlignment=UIButtonConfigurationTitleAlignmentLeading;
    config.contentInsets=NSDirectionalEdgeInsetsMake(6,10,6,10);
    config.baseForegroundColor=TDCyberText();
    config.titleTextAttributesTransformer=^NSDictionary *(NSDictionary *incoming){
        NSMutableDictionary *attrs=[incoming mutableCopy];attrs[NSFontAttributeName]=[UIFont systemFontOfSize:14 weight:UIFontWeightMedium];return attrs;
    };
    config.subtitleTextAttributesTransformer=^NSDictionary *(NSDictionary *incoming){
        NSMutableDictionary *attrs=[incoming mutableCopy];attrs[NSFontAttributeName]=[UIFont systemFontOfSize:11];attrs[NSForegroundColorAttributeName]=TDCyberMuted();return attrs;
    };
    UIButton *button=[UIButton buttonWithConfiguration:config primaryAction:nil];
    button.contentHorizontalAlignment=UIControlContentHorizontalAlignmentLeading;
    button.titleLabel.lineBreakMode=NSLineBreakByTruncatingTail;
    [button.heightAnchor constraintEqualToConstant:48].active=YES;
    __weak typeof(self) weakSelf=self;
    [button addAction:[UIAction actionWithHandler:^(UIAction *action){
        (void)action;TDPrivateBrowser *owner=weakSelf;
        if(owner.address.isFirstResponder)[owner navigateAddress:url];
    }] forControlEvents:UIControlEventTouchUpInside];
    return button;
}
- (void)updateAddressSuggestions {
    [self hideAddressSuggestions];
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||
       !self.address.isFirstResponder||self.tabOverview||[self activeBrowserModal])return;
    NSString *input=self.addressShowingRecent?@"":(self.address.text?:@"");
    NSArray *matches=[self addressMatches:input];
    BOOL search=NO;
    NSURL *destination=TDAddress(input,self.searchEngineID,&search);
    if(!matches.count&&!destination)return;
    UIScrollView *panel=[UIScrollView new];
    panel.backgroundColor=TDCyberPanel();TDCyberOutline(panel,10);
    panel.layer.cornerRadius=10;panel.clipsToBounds=YES;
    panel.keyboardDismissMode=UIScrollViewKeyboardDismissModeNone;
    panel.translatesAutoresizingMaskIntoConstraints=NO;
    UIStackView *rows=[UIStackView new];rows.axis=UILayoutConstraintAxisVertical;
    rows.translatesAutoresizingMaskIntoConstraints=NO;rows.spacing=0;
    [panel addSubview:rows];[self.webContainer addSubview:panel];self.addressSuggestions=panel;
    if(matches.count){
        UILabel *heading=[UILabel new];heading.font=[UIFont preferredFontForTextStyle:UIFontTextStyleCaption2];
        heading.textColor=TDCyberMuted();heading.textAlignment=NSTextAlignmentCenter;
        heading.text=self.addressShowingRecent?[self label:@"Truy cập gần đây" en:@"Recently visited"]:[self label:@"Gợi ý từ lịch sử" en:@"From your history"];
        [heading.heightAnchor constraintEqualToConstant:24].active=YES;
        [rows addArrangedSubview:heading];
    }
    for(NSDictionary *entry in matches){
        NSURL *url=TDHTTPS(entry[@"url"]);
        if(!url)continue;
        NSString *detail=[entry[@"url"] substringFromIndex:8];
        NSString *title=[entry[@"title"] length]?entry[@"title"]:url.host;
        [rows addArrangedSubview:[self suggestionButton:title detail:detail icon:@"clock.arrow.circlepath" url:url]];
    }
    if(destination){
        // Explicit submit only. A history search never calls a remote suggestion service.
        NSString *title=search?[NSString stringWithFormat:[self label:@"Tìm trên %@" en:@"Search %@"],TDSearchEngine(self.searchEngineID)[@"name"]]:[self label:@"Mở địa chỉ" en:@"Open address"];
        [rows addArrangedSubview:[self suggestionButton:title detail:input icon:search?@"magnifyingglass":@"arrow.up.right" url:destination]];
    }
    NSLayoutConstraint *height=[panel.heightAnchor constraintEqualToConstant:48*(matches.count+(destination?1:0))+(matches.count?24:0)];
    height.priority=UILayoutPriorityDefaultHigh;
    NSLayoutConstraint *keyboard=[panel.bottomAnchor constraintLessThanOrEqualToAnchor:self.view.keyboardLayoutGuide.topAnchor];
    keyboard.priority=UILayoutPriorityDefaultHigh+1;
    [NSLayoutConstraint activateConstraints:@[
        [panel.topAnchor constraintEqualToAnchor:self.webContainer.topAnchor],
        [panel.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],
        [panel.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor],
        [panel.bottomAnchor constraintLessThanOrEqualToAnchor:self.webContainer.bottomAnchor],
        height,keyboard,
        [rows.topAnchor constraintEqualToAnchor:panel.contentLayoutGuide.topAnchor],
        [rows.bottomAnchor constraintEqualToAnchor:panel.contentLayoutGuide.bottomAnchor],
        [rows.leadingAnchor constraintEqualToAnchor:panel.contentLayoutGuide.leadingAnchor],
        [rows.trailingAnchor constraintEqualToAnchor:panel.contentLayoutGuide.trailingAnchor],
        [rows.widthAnchor constraintEqualToAnchor:panel.frameLayoutGuide.widthAnchor]
    ]];
}
- (void)setAddressExpanded:(BOOL)expanded {
    // The same text field remains first responder: no keyboard or document replacement.
    // Existing 999-priority toolbar widths allow UIStackView to collapse hidden controls.
    self.homeButton.hidden=expanded;
    self.toolsButton.hidden=expanded;
    self.recipeButton.hidden=expanded;
    self.reloadButton.hidden=expanded;
    self.cancelAddressButton.hidden=!expanded;
    [self.view setNeedsLayout];
    [self.view layoutIfNeeded];
}
- (void)cancelAddressEditing {
    if(!self.address.isFirstResponder)return;
    [self.address resignFirstResponder];
}
- (BOOL)textFieldShouldClear:(UITextField *)field {
    if(field!=self.address)return YES;
    if(self.closed||self.foregroundInactive||!self.regionVisible||self.clearingBrowserData)return NO;
    // Clear the draft only, retain focus and the existing WebKit document.
    field.text=@"";
    self.addressShowingRecent=YES;
    [self updateAddressSuggestions];
    return NO; // Already cleared; avoid a second UIKit edit.
}
- (void)textFieldDidEndEditing:(UITextField *)field {
    if(field==self.address){
        self.addressShowingRecent=NO;[self hideAddressSuggestions];
        WKWebView *tab=self.web;
        NSString *failed=tab?[self.pageFailures objectForKey:tab][@"url"]:nil;
        NSURL *pending=tab?([self.pendingGetURLs objectForKey:tab]?:[self.deferredURLs objectForKey:tab]):nil;
        // Discard unsubmitted edits; navigateAddress sets the submitted URL after resigning.
        field.text=failed.length?failed:(pending.absoluteString?:tab.URL.absoluteString?:self.addressBeforeEditing?:@"");
        self.addressBeforeEditing=nil;
        [self setAddressExpanded:NO];
    }
}
- (void)textFieldDidBeginEditing:(UITextField *)field {
    if(field!=self.address)return;
    self.addressBeforeEditing=[field.text copy];
    [self setAddressExpanded:YES];
    [self.tabSync invalidateControlCapture];
    self.addressShowingRecent=YES;
    [self updateAddressSuggestions];
    if(!field.text.length)return;
    // Select the full URL on focus, after UIKit finishes positioning the caret
    // for the initial tap. Subsequent taps can still move the caret normally.
    NSString *original=[field.text copy];
    __weak typeof(self) weakSelf=self;
    __weak UITextField *weakField=field;
    dispatch_async(dispatch_get_main_queue(),^{
        TDPrivateBrowser *owner=weakSelf;UITextField *address=weakField;
        if(!owner||owner.closed||!owner.regionVisible||owner.foregroundInactive||
           !address||address!=owner.address||!address.isFirstResponder||
           ![address.text isEqualToString:original])return;
        address.selectedTextRange=[address textRangeFromPosition:address.beginningOfDocument
                                                    toPosition:address.endOfDocument];
    });
}
- (BOOL)textFieldShouldReturn:(UITextField *)field {
    NSURL *url=TDAddress(field.text?:@"",self.searchEngineID,NULL);if(!url){[self notice:[self label:@"Địa chỉ không hợp lệ hoặc không phải HTTPS" en:@"Invalid address or not HTTPS"]];return NO;}
    [self navigateAddress:url];return YES;
}
- (BOOL)valid:(NSUInteger)token {
    return self.running&&!self.paused&&!self.closed&&self.regionVisible&&!self.foregroundInactive&&self.generation==token&&self.web==self.recipeWeb&&!self.web.loading&&
       [TDOrigin(self.web.URL) isEqualToString:self.approvedOrigin]&&
       UIApplication.sharedApplication.applicationState==UIApplicationStateActive;
}
- (void)startRecipe {
    if([self.pageFailures objectForKey:self.web]||self.running||self.paused||self.scriptInFlight||self.web.loading||self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||self.extensionLoading||self.tabOverview||[self activeBrowserModal])return;
    NSDictionary *recipe=[self selectedRecipe];if(!recipe||!TDValidRecipe(recipe[@"steps"]))return;
    [self.tabSync invalidateControlCapture];
    [self.pausedRecipes removeObjectForKey:self.web];self.steps=[recipe[@"steps"] copy];
    self.approvedOrigin=recipe[@"origin"];if(!self.approvedOrigin.length)return;
    self.recipeWeb=self.web;self.running=YES;self.stepIndex=0;
    [self advance:++self.generation];
}
- (void)updateWaitStatus:(NSTimeInterval)remaining {
    NSInteger seconds=(NSInteger)ceil(MAX(0,remaining));
    self.lastTaskStatus=[NSString stringWithFormat:@"%@ %lu/%lu · %@ %02ld:%02ld",
        [self label:@"Bước" en:@"Step"],(unsigned long)self.stepIndex,(unsigned long)self.steps.count,
        self.paused?[self label:@"Tạm dừng" en:@"Paused"]:[self label:@"Chờ" en:@"Wait"],
        (long)(seconds/60),(long)(seconds%60)];
    [self refreshStatus];
}
- (void)beginWait:(NSTimeInterval)seconds token:(NSUInteger)token {
    [self.waitTimer invalidate];self.waiting=YES;
    self.waitDeadline=NSProcessInfo.processInfo.systemUptime+MAX(0,seconds);
    [self updateWaitStatus:seconds];
    __weak typeof(self) weakSelf=self;
    self.waitTimer=[NSTimer timerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *timer){
        TDPrivateBrowser *owner=weakSelf;
        if(!owner||![owner valid:token]){[timer invalidate];return;}
        NSTimeInterval left=owner.waitDeadline-NSProcessInfo.processInfo.systemUptime;
        if(left<=0){
            // Never present a click confirmation on top of the tools sheet.
            if([owner activeBrowserModal]){[owner pauseRecipe];return;}
            [timer invalidate];owner.waitTimer=nil;owner.waiting=NO;[owner advance:token];
        }else [owner updateWaitStatus:left];
    }];
    [[NSRunLoop mainRunLoop] addTimer:self.waitTimer forMode:NSRunLoopCommonModes];
}
- (void)pauseRecipe {
    if(!self.running||!self.waiting)return;
    self.waitRemaining=MAX(0,self.waitDeadline-NSProcessInfo.processInfo.systemUptime);
    [self.waitTimer invalidate];self.waitTimer=nil;
    self.running=NO;self.paused=YES;self.generation++;
    [self updateWaitStatus:self.waitRemaining];
}
- (void)resumeRecipe {
    if(self.foregroundInactive||!self.paused||!self.waiting||self.web!=self.recipeWeb||self.web.loading||
        ![TDOrigin(self.web.URL) isEqualToString:self.approvedOrigin])return;
    self.running=YES;self.paused=NO;[self beginWait:self.waitRemaining token:++self.generation];
}
- (void)advance:(NSUInteger)token {
    if(![self valid:token]){if(self.running&&self.generation==token)[self stopRecipe];return;}
    if(self.stepIndex>=self.steps.count){[self finish:[self label:@"Hoàn tất kịch bản" en:@"Recipe complete"]];return;}
    NSDictionary *step=self.steps[self.stepIndex++];
    self.lastTaskStatus=[NSString stringWithFormat:@"%@ %lu/%lu",[self label:@"Bước" en:@"Step"],(unsigned long)self.stepIndex,(unsigned long)self.steps.count];[self refreshStatus];
    if([step[@"kind"] isEqual:@"wait"]){
        [self beginWait:[step[@"seconds"] doubleValue] token:token];
    }else if([step[@"kind"] isEqual:@"scroll"]){
        [self.web callAsyncJavaScript:@"window.scrollBy(0,pixels); return true;" arguments:@{@"pixels":step[@"pixels"]}
            inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld completionHandler:^(id result,NSError *error){
                if(![self valid:token])return;
                if(error){[self finish:[self label:@"Không cuộn được" en:@"Scroll failed"]];return;}
                [self advance:token];
            }];
    }else if([step[@"kind"] isEqual:@"click"]){
        // Explicit approval for each click: no unattended verification or ad interactions.
        NSString *selector=step[@"selector"];
        UIAlertController *alert=[UIAlertController alertControllerWithTitle:[self label:@"Xác nhận thao tác" en:@"Confirm action"]
            message:[NSString stringWithFormat:@"%@\n%@",self.web.URL.host?:@"",selector] preferredStyle:UIAlertControllerStyleAlert];
        self.pendingConfirmation=alert;
        __weak typeof(self) weakSelf=self;
        [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Dừng" en:@"Stop"] style:UIAlertActionStyleCancel handler:^(UIAlertAction *a){(void)a;[weakSelf stopRecipe];}]];
        [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Thực hiện" en:@"Execute"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
            (void)a;TDPrivateBrowser *owner=weakSelf;if(!owner)return;owner.pendingConfirmation=nil;
            if(![owner valid:token])return;
            [owner.web callAsyncJavaScript:@"const e=document.querySelector(selector); if (!(e instanceof HTMLElement)||e.matches(':disabled,[aria-disabled=true]')||!e.getClientRects().length) return false; e.click(); return true;"
                arguments:@{@"selector":selector} inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld completionHandler:^(id result,NSError *error){
                    if(![owner valid:token])return;
                    if(error||![result isKindOfClass:NSNumber.class]||![result boolValue]){[owner finish:[owner label:@"Không tìm thấy phần tử hợp lệ" en:@"No valid element found"]];return;}
                    [owner advance:token];
                }];
        }]];
        [self presentBrowserModal:alert];
    }else [self stopRecipe];
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url=action.request.URL;
    // Never open native/app/file schemes or give arbitrary websites access to the host app.
    BOOL allowed=TDHTTPS(url.absoluteString?:@"")!=nil;
    // Normal HTML subframes can use about:blank/srcdoc. Do not allow these as top-level
    // destinations, or permit file, data, custom schemes or invalid TLS.
    if(action.targetFrame&&!action.targetFrame.isMainFrame&&
        [@[@"about:blank",@"about:srcdoc"] containsObject:url.absoluteString])allowed=YES;
    if(web==self.recipeWeb&&(action.targetFrame.isMainFrame||!action.targetFrame)){[self stopRecipe];}
    if(action.targetFrame.isMainFrame)[self.pausedRecipes removeObjectForKey:web];
    if(allowed&&action.targetFrame.isMainFrame){
        if([action.request.HTTPMethod isEqualToString:@"GET"])[self.pendingGetURLs setObject:url forKey:web];
        else [self.pendingGetURLs removeObjectForKey:web];
    }
    if(allowed&&action.targetFrame.isMainFrame&&action.navigationType==WKNavigationTypeLinkActivated&&[action.request.HTTPMethod isEqual:@"GET"]&&web==self.web&&[self canSyncTabs]){
        [self.tabSync mirrorLinkFrom:web URL:url];
    }
    decisionHandler(allowed?WKNavigationActionPolicyAllow:WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)nav {
    if(web==self.web){[self.cyberHome removeFromSuperview];self.cyberHome=nil;}
    [self clearPageFailure:web];
    [self.tabPreviews removeObjectForKey:web];[self.previewRequests removeObjectForKey:web];
    if(self.tabOverview)[self rebuildTabOverview];[self refreshPageProgress];
    if(web==self.web){[self cancelURLImport];[self cancelFileImport];self.documentEpoch++;self.autoScriptQueue=nil;[self.tabSync invalidateControlCapture];}
    // A replaced document cannot own a live script result. Invalidate only that tab.
    if(web==self.executingScriptWeb){self.scriptRunToken++;self.scriptInFlight=NO;self.executingScriptWeb=nil;self.autoScriptQueue=nil;}
    [self.pausedRecipes removeObjectForKey:web];
    if(web==self.recipeWeb)[self stopRecipe];
    if(web==self.web&&!self.running&&!self.paused){self.lastTaskStatus=nil;[self refreshStatus];}
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)nav {
    if(web==self.preloadingTab){self.preloadingTab=nil;self.preloadingURL=nil;}
    [self clearPageFailure:web];
    // Only restore a successfully completed GET; never replay a POST body.
    if([self.pendingGetURLs objectForKey:web]){
        NSURL *url=TDHTTPS(web.URL.absoluteString?:@"");
        if(url){[self.restorableURLs setObject:url forKey:web];[self.tabSync recordGET:web];[self recordVisit:web];}
    }
    [self.pendingGetURLs removeObjectForKey:web];
    [self saveTabSession];
    // FIX: A slow navigation must not overwrite an address the user is typing.
    if(web==self.web&&!self.address.isFirstResponder)self.address.text=web.URL.absoluteString;
    [self refreshTabs];[self refreshStatus];
    if([self.suppressAutomaticOnce containsObject:web])[self.suppressAutomaticOnce removeObject:web];
    else if(web==self.web)[self queueAutomaticScriptsForWeb:web];
    // Capture a real thumbnail after the visible document finishes rendering.
    if(web==self.web){__weak typeof(self) weakSelf=self;NSURL *finishedURL=web.URL;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,250*NSEC_PER_MSEC),dispatch_get_main_queue(),^{TDPrivateBrowser *o=weakSelf;if(o.web==web&&[web.URL isEqual:finishedURL]&&!web.loading)[o capturePreview:web];});
    }
    [self refreshPageProgress];[self scheduleSavedHomePreload];
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    if(web==self.preloadingTab){
        NSURL *retry=self.preloadingURL;self.preloadingTab=nil;self.preloadingURL=nil;
        if(retry)[self.deferredURLs setObject:retry forKey:web];
        [self.suppressAutomaticOnce removeObject:web];[self.pendingGetURLs removeObjectForKey:web];
        [self refreshTabs];[self scheduleSavedHomePreload];return;
    }
    if(error.code==NSURLErrorCancelled&&[error.domain isEqualToString:NSURLErrorDomain])return;
    NSURL *pendingGet=[self.pendingGetURLs objectForKey:web];
    [self.pendingGetURLs removeObjectForKey:web];
    if(web==self.recipeWeb)[self finish:nil]; // Native page error surface is the only navigation error UI.
    [self recordPageFailure:error web:web retryURL:pendingGet];
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)nav withError:(NSError *)error {
    [self webView:web didFailProvisionalNavigation:nav withError:error];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if(web==self.preloadingTab){
        NSURL *retry=self.preloadingURL;self.preloadingTab=nil;self.preloadingURL=nil;
        if(retry)[self.deferredURLs setObject:retry forKey:web];[self.pendingGetURLs removeObjectForKey:web];[self.suppressAutomaticOnce removeObject:web];[self refreshTabs];return;
    }
    if(web==self.web){[self cancelURLImport];[self cancelFileImport];[self cancelPageDialog];[self.tabSync invalidateControlCapture];self.documentEpoch++;self.autoScriptQueue=nil;}
    [self.suppressAutomaticOnce removeObject:web];[self.pendingGetURLs removeObjectForKey:web];[self.tabPreviews removeObjectForKey:web];[self.previewRequests removeObjectForKey:web];
    [self.pausedRecipes removeObjectForKey:web];
    if(web==self.executingScriptWeb){self.scriptRunToken++;self.scriptInFlight=NO;self.executingScriptWeb=nil;self.autoScriptQueue=nil;}
    if(web==self.recipeWeb)[self finish:nil];
    NSURL *lastGET=[self.restorableURLs objectForKey:web];
    [self recordPageFailure:[NSError errorWithDomain:WKErrorDomain code:WKErrorWebContentProcessTerminated userInfo:nil] web:web retryURL:[lastGET isEqual:web.URL]?lastGET:nil];
}
// Always resolve a WebKit JavaScript dialog exactly once, including on lifecycle changes.
- (void)resolvePageDialog:(BOOL)accepted dismiss:(BOOL)dismiss {
    UIAlertController *dialog=self.pageDialog;
    void (^reply)(BOOL,NSString *)=self.pageDialogReply;
    NSString *value=dialog.textFields.firstObject.text;
    self.pageDialog=nil;self.pageDialogReply=nil;
    if(self.browserModal==dialog)self.browserModal=nil;
    if(dismiss&&dialog.presentingViewController)[dialog dismissViewControllerAnimated:NO completion:nil];
    if(reply)reply(accepted,value);
}
- (void)cancelPageDialog {[self resolvePageDialog:NO dismiss:YES];}
- (void)showPageDialog:(WKWebView *)web frame:(WKFrameInfo *)frame message:(NSString *)message
                 kind:(NSUInteger)kind defaultText:(NSString *)defaultText reply:(void(^)(BOOL,NSString *))reply {
    if(self.closed||!self.regionVisible||self.foregroundInactive||web!=self.web||
       !self.embeddedHost.viewIfLoaded.window||self.embeddedHost.presentedViewController||self.pageDialog){
        reply(NO,nil);return;
    }
    NSString *origin=frame.securityOrigin.host;
    if(!origin.length)origin=[self label:@"Trang web" en:@"Web page"];
    UIAlertController *dialog=[UIAlertController alertControllerWithTitle:origin
        message:message preferredStyle:UIAlertControllerStyleAlert];
    if(kind==2)[dialog addTextFieldWithConfigurationHandler:^(UITextField *field){field.text=defaultText;}];
    __weak typeof(self) weakSelf=self;
    if(kind!=0)[dialog addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"]
        style:UIAlertActionStyleCancel handler:^(UIAlertAction *action){(void)action;[weakSelf resolvePageDialog:NO dismiss:NO];}]];
    [dialog addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault
        handler:^(UIAlertAction *action){(void)action;[weakSelf resolvePageDialog:YES dismiss:NO];}]];
    self.pageDialog=dialog;self.pageDialogReply=reply;
    [self presentBrowserModal:dialog];
    if(self.browserModal!=dialog)[self cancelPageDialog];
}
- (void)webView:(WKWebView *)web runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    [self showPageDialog:web frame:frame message:message kind:0 defaultText:nil reply:^(BOOL accepted,NSString *value){(void)accepted;(void)value;completionHandler();}];
}
- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completionHandler {
    [self showPageDialog:web frame:frame message:message kind:1 defaultText:nil reply:^(BOOL accepted,NSString *value){(void)value;completionHandler(accepted);}];
}
- (void)webView:(WKWebView *)web runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt defaultText:(NSString *)defaultText initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString *))completionHandler {
    [self showPageDialog:web frame:frame message:prompt kind:2 defaultText:defaultText reply:^(BOOL accepted,NSString *value){completionHandler(accepted?(value?:@""):nil);}];
}
- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    // WebKit enforces user activation for JavaScript window.open because
    // javaScriptCanOpenWindowsAutomatically remains NO. A user-triggered
    // window.open can be classified as Other rather than LinkActivated.
    if(self.closed||!self.regionVisible||self.foregroundInactive||self.clearingBrowserData||web!=self.web||action.targetFrame||
       self.scriptInFlight||configuration.websiteDataStore!=self.dataStore)return nil;
    if((action.navigationType!=WKNavigationTypeLinkActivated&&action.navigationType!=WKNavigationTypeOther)||
       ![action.request.HTTPMethod isEqualToString:@"GET"]||!TDHTTPS(action.request.URL.absoluteString?:@"")){
        [self notice:[self label:@"Không thể mở loại liên kết này trong tab mới" en:@"This link cannot open in a new tab"]];return nil;
    }
    if(self.tabs.count>=TDMaxTabs){
        [self notice:[self label:@"Đã đạt giới hạn 8 tab" en:@"8-tab limit reached"]];return nil;
    }
    configuration.preferences.javaScriptCanOpenWindowsAutomatically=NO;
    configuration.defaultWebpagePreferences.allowsContentJavaScript=YES;
    // Return the actual configured child to WebKit; do not replay the request.
    return [self attachTabWithConfiguration:configuration];
}
@end

int32_t td_open_private_browser(const char *rawURL,const char *rawRecipe,bool vi,const char *rawScope,double x,double y,double width,double height) {
    @autoreleasepool {
        NSString *urlString=rawURL?[NSString stringWithUTF8String:rawURL]:nil;
        NSURL *url=TDHTTPS(urlString?:@"");
        NSData *data=rawRecipe?[[NSString stringWithUTF8String:rawRecipe] dataUsingEncoding:NSUTF8StringEncoding]:nil;
        id steps=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
        NSString *scope=rawScope?[NSString stringWithUTF8String:rawScope]:nil;
        if(!url||![steps isKindOfClass:NSArray.class]||scope.length!=64||
            [scope rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location!=NSNotFound)return 0;
        __block int32_t result=0;
        void(^open)(void)=^{
            CGRect fraction=CGRectMake(x,y,width,height);
            if([TDClearingProfiles containsObject:scope]&&(!currentBrowser||![currentBrowser.accountScope isEqualToString:scope]))return;
            if(currentBrowser&&![currentBrowser.accountScope isEqualToString:scope])[currentBrowser closeBrowser];
            if(currentBrowser){
                TDPrivateBrowser *browser=currentBrowser;
                if(browser.vi!=vi)[browser updateLanguage:vi];
                // Layout updates must never overwrite a tab-selected recipe or running snapshot.
                result=[browser setRegion:fraction]?1:0;return;
            }
            UIViewController *host=TDPresenter();if(!host||!TDHostWeb(host.view)||host.isBeingDismissed||[host isKindOfClass:UIAlertController.class])return;
            TDPrivateBrowser *browser=[TDPrivateBrowser new];browser.initialURL=url;browser.steps=@[];browser.vi=vi;browser.accountScope=scope;
            currentBrowser=browser;
            [browser attachToHost:host];result=[browser setRegion:fraction]?1:0;
            if(!result)[browser closeBrowser];
        };
        if(NSThread.isMainThread)open();else dispatch_sync(dispatch_get_main_queue(),open);
        return result;
    }
}
void td_hide_private_browser(void) {
    void(^hide)(void)=^{[currentBrowser hideRegion];};
    if(NSThread.isMainThread)hide();else dispatch_sync(dispatch_get_main_queue(),hide);
}
void td_close_private_browser(void) {
    void(^close)(void)=^{[currentBrowser closeBrowser];};
    if(NSThread.isMainThread)close();else dispatch_sync(dispatch_get_main_queue(),close);
}
