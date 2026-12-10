#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <stdbool.h>
#import <stdint.h>

static NSURL *TDHTTPS(NSString *raw) {
    NSURLComponents *parts=[NSURLComponents componentsWithString:raw];
    if(![parts.scheme.lowercaseString isEqualToString:@"https"] || !parts.host.length ||
       parts.user.length || parts.password.length) return nil;
    return parts.URL;
}
static NSString *TDOrigin(NSURL *url) {
    if(!url || ![url.scheme.lowercaseString isEqualToString:@"https"] || !url.host.length) return @"";
    return [NSString stringWithFormat:@"https://%@:%@",url.host.lowercaseString,url.port?:@443];
}
static UIViewController *TDPresenter(void) {
    for(UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if(scene.activationState!=UISceneActivationStateForegroundActive || ![scene isKindOfClass:UIWindowScene.class])continue;
        for(UIWindow *window in ((UIWindowScene *)scene).windows)if(window.isKeyWindow){
            UIViewController *vc=window.rootViewController;
            while(vc.presentedViewController)vc=vc.presentedViewController;
            return vc;
        }
    }
    return nil;
}

@interface TDPrivateBrowser : UIViewController <WKNavigationDelegate,UITextFieldDelegate,WKUIDelegate>
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) UITextField *address;
@property(nonatomic,strong) UILabel *status;
@property(nonatomic,strong) UIButton *startButton;
@property(nonatomic,strong) UIButton *stopButton;
@property(nonatomic,strong) NSURL *initialURL;
@property(nonatomic,copy) NSArray<NSDictionary *> *steps;
@property(nonatomic,copy) NSString *approvedOrigin;
@property(nonatomic,assign) BOOL vi;
@property(nonatomic,assign) BOOL running;
@property(nonatomic,assign) NSUInteger generation;
@property(nonatomic,assign) NSUInteger stepIndex;
@property(nonatomic,assign) BOOL closed;
@property(nonatomic,strong) UIAlertController *pendingConfirmation;
@end
static TDPrivateBrowser *currentBrowser;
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
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor=UIColor.systemBackgroundColor;
    self.view.tintColor=[UIColor colorWithRed:0.03 green:0.36 blue:0.24 alpha:1];
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    config.websiteDataStore=WKWebsiteDataStore.nonPersistentDataStore;
    config.userContentController=[WKUserContentController new];
    config.preferences.javaScriptCanOpenWindowsAutomatically=NO;
    self.web=[[WKWebView alloc] initWithFrame:CGRectZero configuration:config];
    self.web.navigationDelegate=self;self.web.UIDelegate=self;
    self.address=[UITextField new];self.address.borderStyle=UITextBorderStyleRoundedRect;
    self.address.keyboardType=UIKeyboardTypeURL;self.address.autocapitalizationType=UITextAutocapitalizationTypeNone;
    self.address.autocorrectionType=UITextAutocorrectionTypeNo;self.address.returnKeyType=UIReturnKeyGo;
    self.address.delegate=self;self.address.text=self.initialURL.absoluteString;
    self.address.clearButtonMode=UITextFieldViewModeWhileEditing;
    [self.address.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    self.status=[UILabel new];self.status.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
    self.status.textColor=UIColor.secondaryLabelColor;self.status.numberOfLines=2;
    self.status.text=[self label:@"Trình duyệt riêng tư" en:@"Private browser"];
    self.startButton=[self button:[self label:@"Chạy Auto" en:@"Run Auto"] action:@selector(startRecipe)];
    self.stopButton=[self button:[self label:@"Dừng" en:@"Stop"] action:@selector(stopRecipe)];
    self.stopButton.enabled=NO;self.startButton.enabled=NO;
    UIStackView *navigation=[[UIStackView alloc] initWithArrangedSubviews:@[
        [self button:@"‹" action:@selector(back)], [self button:@"›" action:@selector(forward)],
        [self button:[self label:@"Tải lại" en:@"Reload"] action:@selector(reload)],
        [self button:[self label:@"Đóng" en:@"Close"] action:@selector(closeBrowser)]]];
    navigation.distribution=UIStackViewDistributionFillEqually;
    UIStackView *actions=[[UIStackView alloc] initWithArrangedSubviews:@[self.startButton,self.stopButton]];
    actions.distribution=UIStackViewDistributionFillEqually;
    UIStackView *stack=[[UIStackView alloc] initWithArrangedSubviews:@[navigation,self.address,self.status,self.web,actions]];
    stack.axis=UILayoutConstraintAxisVertical;stack.spacing=4;stack.translatesAutoresizingMaskIntoConstraints=NO;
    [self.view addSubview:stack];UILayoutGuide *safe=self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [stack.topAnchor constraintEqualToAnchor:safe.topAnchor],
        [stack.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor],
        [stack.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:8],
        [stack.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-8]
    ]];
    [self.web setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisVertical];
    [self.web setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisVertical];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(applicationResigned:) name:UIApplicationWillResignActiveNotification object:nil];
    [self.web loadRequest:[NSURLRequest requestWithURL:self.initialURL]];
}
- (void)applicationResigned:(NSNotification *)notification {(void)notification;[self closeBrowser];}
- (void)dealloc {[[NSNotificationCenter defaultCenter] removeObserver:self];}
- (void)finish:(NSString *)message {
    self.running=NO;self.generation++;self.stopButton.enabled=NO;
    self.startButton.enabled=!self.web.loading&&self.steps.count>0&&!self.closed;
    self.status.text=message;
}
- (void)stopRecipe {
    [self finish:[self label:@"Đã dừng" en:@"Stopped"]];
    [self.pendingConfirmation dismissViewControllerAnimated:NO completion:nil];self.pendingConfirmation=nil;
}
- (void)closeBrowser {
    if(self.closed)return;
    self.closed=YES;[self stopRecipe];[self.web stopLoading];self.web.navigationDelegate=nil;self.web.UIDelegate=nil;
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    if(currentBrowser==self)currentBrowser=nil;
    UIViewController *host=self.presentingViewController;
    [host dismissViewControllerAnimated:NO completion:nil];
}
- (void)back {[self stopRecipe];if(self.web.canGoBack)[self.web goBack];}
- (void)forward {[self stopRecipe];if(self.web.canGoForward)[self.web goForward];}
- (void)reload {[self stopRecipe];[self.web reload];}
- (BOOL)textFieldShouldReturn:(UITextField *)field {
    NSURL *url=TDHTTPS(field.text?:@"");if(!url){self.status.text=[self label:@"Chỉ hỗ trợ HTTPS" en:@"HTTPS only"];return NO;}
    [self stopRecipe];[field resignFirstResponder];[self.web loadRequest:[NSURLRequest requestWithURL:url]];return YES;
}
- (BOOL)valid:(NSUInteger)token {
    return self.running&&!self.closed&&self.generation==token&&!self.web.loading&&
       [TDOrigin(self.web.URL) isEqualToString:self.approvedOrigin]&&
       UIApplication.sharedApplication.applicationState==UIApplicationStateActive;
}
- (void)startRecipe {
    if(self.running||self.web.loading||!self.steps.count||self.closed)return;
    if(![TDOrigin(self.web.URL) isEqualToString:TDOrigin(self.initialURL)]){
        self.status.text=[self label:@"Chỉ chạy trên miền HTTPS đã chọn ban đầu" en:@"Run only on the original approved HTTPS origin"];return;
    }
    self.approvedOrigin=TDOrigin(self.web.URL);if(!self.approvedOrigin.length)return;
    self.running=YES;self.stepIndex=0;self.startButton.enabled=NO;self.stopButton.enabled=YES;
    [self advance:++self.generation];
}
- (void)advance:(NSUInteger)token {
    if(![self valid:token]){if(self.running&&self.generation==token)[self stopRecipe];return;}
    if(self.stepIndex>=self.steps.count){[self finish:[self label:@"Hoàn tất kịch bản" en:@"Recipe complete"]];return;}
    NSDictionary *step=self.steps[self.stepIndex++];
    self.status.text=[NSString stringWithFormat:@"%@ %lu/%lu",[self label:@"Bước" en:@"Step"],(unsigned long)self.stepIndex,(unsigned long)self.steps.count];
    if([step[@"kind"] isEqual:@"wait"]){
        self.status.text=[self.status.text stringByAppendingFormat:@" · %@ %@s",[self label:@"Chờ" en:@"Wait"],step[@"seconds"]];
        __weak typeof(self) weakSelf=self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(int64_t)([step[@"seconds"] doubleValue]*NSEC_PER_SEC)),dispatch_get_main_queue(),^{[weakSelf advance:token];});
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
        [self presentViewController:alert animated:YES completion:nil];
    }else [self stopRecipe];
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url=action.request.URL;
    // Never open native/app/file schemes or give arbitrary websites access to the host app.
    BOOL allowed=TDHTTPS(url.absoluteString?:@"")!=nil;
    if(action.targetFrame.isMainFrame||!action.targetFrame){if(self.running)[self stopRecipe];}
    decisionHandler(allowed?WKNavigationActionPolicyAllow:WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)nav {
    if(self.running)[self stopRecipe];self.startButton.enabled=NO;self.status.text=[self label:@"Đang tải…" en:@"Loading…"];
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)nav {
    self.address.text=web.URL.absoluteString;
    self.startButton.enabled=self.steps.count>0&&[TDOrigin(web.URL) isEqualToString:TDOrigin(self.initialURL)];
    self.status.text=[self label:@"Sẵn sàng · HTTPS" en:@"Ready · HTTPS"];
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    [self finish:[self label:@"Không tải được trang" en:@"Page load failed"]];self.startButton.enabled=NO;
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)nav withError:(NSError *)error {
    [self webView:web didFailProvisionalNavigation:nav withError:error];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    [self finish:[self label:@"Trang đã dừng; hãy tải lại" en:@"Page stopped; reload to continue"]];self.startButton.enabled=NO;
}
- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    // Do not open unmanaged windows or automatically follow popup destinations.
    return nil;
}
@end

int32_t td_open_private_browser(const char *rawURL,const char *rawRecipe,bool vi) {
    @autoreleasepool {
        NSString *urlString=rawURL?[NSString stringWithUTF8String:rawURL]:nil;
        NSURL *url=TDHTTPS(urlString?:@"");
        NSData *data=rawRecipe?[[NSString stringWithUTF8String:rawRecipe] dataUsingEncoding:NSUTF8StringEncoding]:nil;
        id steps=data?[NSJSONSerialization JSONObjectWithData:data options:0 error:NULL]:nil;
        if(!url||![steps isKindOfClass:NSArray.class])return 0;
        __block int32_t result=0;
        void(^open)(void)=^{
            UIViewController *host=TDPresenter();if(!host||currentBrowser||host.isBeingDismissed||[host isKindOfClass:UIAlertController.class])return;
            TDPrivateBrowser *browser=[TDPrivateBrowser new];browser.initialURL=url;browser.steps=steps;browser.vi=vi;
            browser.modalPresentationStyle=UIModalPresentationFullScreen;currentBrowser=browser;
            [host presentViewController:browser animated:YES completion:nil];result=1;
        };
        if(NSThread.isMainThread)open();else dispatch_sync(dispatch_get_main_queue(),open);
        return result;
    }
}
void td_close_private_browser(void) {
    void(^close)(void)=^{[currentBrowser closeBrowser];};
    if(NSThread.isMainThread)close();else dispatch_sync(dispatch_get_main_queue(),close);
}
