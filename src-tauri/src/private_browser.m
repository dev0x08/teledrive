#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <stdbool.h>
#import <stdint.h>
#import <math.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <Availability.h>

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

@interface TDPrivateBrowser : UIViewController <WKNavigationDelegate,UITextFieldDelegate,WKUIDelegate,UIDocumentPickerDelegate>
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) UITextField *address;
@property(nonatomic,strong) UILabel *status;
@property(nonatomic,strong) UIButton *toolsButton;
@property(nonatomic,strong) UIView *webContainer;
@property(nonatomic,strong) UISegmentedControl *tabPicker;
@property(nonatomic,strong) UIButton *addTabButton;
@property(nonatomic,strong) UIButton *closeTabButton;
@property(nonatomic,strong) NSMutableArray<WKWebView *> *tabs;
@property(nonatomic,strong) WKWebsiteDataStore *dataStore;
@property(nonatomic,strong) WKProcessPool *processPool;
@property(nonatomic,strong) UIDocumentPickerViewController *importPicker;
@property(nonatomic,copy) NSString *importKind;
@property(nonatomic,copy) NSString *importOrigin;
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
@property(nonatomic,strong) UIAlertController *toolsPopup;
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
- (void)confirmScript;
- (void)importCSSFolder:(NSURL *)folder origin:(NSString *)origin;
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
    self.tabs=[NSMutableArray array];
    self.dataStore=WKWebsiteDataStore.nonPersistentDataStore;
    self.processPool=[WKProcessPool new];
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        WKWebExtensionControllerConfiguration *configuration=[WKWebExtensionControllerConfiguration nonPersistentConfiguration];
        configuration.defaultWebsiteDataStore=self.dataStore;
        self.extensionController=[[WKWebExtensionController alloc] initWithConfiguration:configuration];
    }
#endif
    self.webContainer=[UIView new];
    self.tabPicker=[[UISegmentedControl alloc] initWithItems:@[]];
    self.tabPicker.apportionsSegmentWidthsByContent=NO;
    [self.tabPicker addTarget:self action:@selector(selectTab) forControlEvents:UIControlEventValueChanged];
    [self.tabPicker.heightAnchor constraintGreaterThanOrEqualToConstant:36].active=YES;
    self.addTabButton=[self button:@"+" action:@selector(addTab)];
    self.addTabButton.accessibilityLabel=[self label:@"Tab mới" en:@"New tab"];
    self.closeTabButton=[self button:@"×" action:@selector(closeTab)];
    self.closeTabButton.accessibilityLabel=[self label:@"Đóng tab" en:@"Close tab"];
    for(UIButton *button in @[self.addTabButton,self.closeTabButton])
        [button.widthAnchor constraintEqualToConstant:44].active=YES;
    self.address=[UITextField new];self.address.borderStyle=UITextBorderStyleRoundedRect;
    self.address.keyboardType=UIKeyboardTypeURL;self.address.autocapitalizationType=UITextAutocapitalizationTypeNone;
    self.address.autocorrectionType=UITextAutocorrectionTypeNo;self.address.returnKeyType=UIReturnKeyGo;
    self.address.delegate=self;self.address.text=self.initialURL.absoluteString;
    self.address.clearButtonMode=UITextFieldViewModeWhileEditing;
    [self.address.heightAnchor constraintGreaterThanOrEqualToConstant:44].active=YES;
    self.status=[UILabel new];self.status.font=[UIFont preferredFontForTextStyle:UIFontTextStyleFootnote];
    self.status.textColor=UIColor.secondaryLabelColor;self.status.numberOfLines=2;
    self.status.text=[self label:@"Trình duyệt riêng tư" en:@"Private browser"];
    self.toolsButton=[self button:@"" action:@selector(showTools)];
    [self.toolsButton setImage:[UIImage systemImageNamed:@"puzzlepiece.extension"]?:[UIImage systemImageNamed:@"ellipsis.circle"] forState:UIControlStateNormal];
    self.toolsButton.accessibilityLabel=[self label:@"Tiện ích mở rộng" en:@"Extensions and tools"];
    UIStackView *navigation=[[UIStackView alloc] initWithArrangedSubviews:@[
        [self button:@"‹" action:@selector(back)], [self button:@"›" action:@selector(forward)],
        [self button:[self label:@"Tải lại" en:@"Reload"] action:@selector(reload)],
        self.toolsButton,
        [self button:[self label:@"Đóng" en:@"Close"] action:@selector(closeBrowser)]]];
    navigation.distribution=UIStackViewDistributionFillEqually;
    UIStackView *tabBar=[[UIStackView alloc] initWithArrangedSubviews:@[self.tabPicker,self.addTabButton,self.closeTabButton]];
    tabBar.spacing=4;tabBar.alignment=UIStackViewAlignmentCenter;
    UIStackView *stack=[[UIStackView alloc] initWithArrangedSubviews:@[tabBar,self.address,self.status,self.webContainer,navigation]];
    stack.axis=UILayoutConstraintAxisVertical;stack.spacing=4;stack.translatesAutoresizingMaskIntoConstraints=NO;
    [self.view addSubview:stack];UILayoutGuide *safe=self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [stack.topAnchor constraintEqualToAnchor:safe.topAnchor],
        [stack.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor],
        [stack.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:8],
        [stack.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-8]
    ]];
    [self.webContainer setContentHuggingPriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisVertical];
    [self.webContainer setContentCompressionResistancePriority:UILayoutPriorityDefaultLow forAxis:UILayoutConstraintAxisVertical];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(applicationResigned:) name:UIApplicationWillResignActiveNotification object:nil];
    [self createTab:self.initialURL];
}
- (void)refreshTabs {
    [self.tabPicker removeAllSegments];
    for(NSUInteger i=0;i<self.tabs.count;i++){
        WKWebView *tab=self.tabs[i];
        NSString *title=tab.URL.host;
        if(!title.length)title=[NSString stringWithFormat:@"%@ %lu",[self label:@"Tab" en:@"Tab"],(unsigned long)i+1];
        if(title.length>12)title=[[title substringToIndex:11] stringByAppendingString:@"…"];
        [self.tabPicker insertSegmentWithTitle:title atIndex:i animated:NO];
    }
    NSUInteger index=[self.tabs indexOfObjectIdenticalTo:self.web];
    self.tabPicker.selectedSegmentIndex=index==NSNotFound?UISegmentedControlNoSegment:(NSInteger)index;
    self.addTabButton.enabled=self.tabs.count<4;
    self.closeTabButton.enabled=self.tabs.count>1;
}
- (void)refreshStatus {
    if(self.running||self.paused){
        self.status.hidden=NO;
        self.status.text=self.lastTaskStatus?:[self label:@"Đang chạy" en:@"Running"];
    }else{
        self.status.hidden=!self.lastTaskStatus.length;
        self.status.text=self.lastTaskStatus;
    }
}
- (void)showTab:(WKWebView *)tab {
    if(!tab||tab==self.web)return;
    if(self.running){
        if(self.waiting)[self pauseRecipe];
        else [self stopRecipe];
    }
    self.documentEpoch++;
    self.web=tab;
    for(WKWebView *view in self.tabs)view.hidden=view!=tab;
    self.address.text=tab.URL.absoluteString?:@"";
    [self refreshTabs];[self refreshStatus];
}
- (void)createTab:(NSURL *)url {
    if(self.closed||self.tabs.count>=4)return;
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    config.websiteDataStore=self.dataStore;
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*))config.webExtensionController=self.extensionController;
#endif
    config.processPool=self.processPool;
    config.userContentController=[WKUserContentController new];
    config.preferences.javaScriptCanOpenWindowsAutomatically=NO;
    WKWebView *tab=[[WKWebView alloc] initWithFrame:CGRectZero configuration:config];
    tab.navigationDelegate=self;tab.UIDelegate=self;
    tab.translatesAutoresizingMaskIntoConstraints=NO;tab.hidden=YES;
    [self.tabs addObject:tab];[self.webContainer addSubview:tab];
    [NSLayoutConstraint activateConstraints:@[
        [tab.leadingAnchor constraintEqualToAnchor:self.webContainer.leadingAnchor],
        [tab.trailingAnchor constraintEqualToAnchor:self.webContainer.trailingAnchor],
        [tab.topAnchor constraintEqualToAnchor:self.webContainer.topAnchor],
        [tab.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor]
    ]];
    [self showTab:tab];
    if(url)[tab loadRequest:[NSURLRequest requestWithURL:url]];
    else [self.address becomeFirstResponder];
}
- (void)addTab {[self createTab:nil];}
- (void)selectTab {
    NSInteger index=self.tabPicker.selectedSegmentIndex;
    if(index>=0&&(NSUInteger)index<self.tabs.count)[self showTab:self.tabs[(NSUInteger)index]];
}
- (void)closeTab {
    if(self.tabs.count<=1||!self.web)return;
    WKWebView *tab=self.web;
    if(tab==self.recipeWeb)[self stopRecipe];
    NSUInteger index=[self.tabs indexOfObjectIdenticalTo:tab];
    if(index==NSNotFound)return;
    [tab stopLoading];tab.navigationDelegate=nil;tab.UIDelegate=nil;[tab removeFromSuperview];
    [self.tabs removeObjectAtIndex:index];self.web=nil;
    [self showTab:self.tabs[MIN(index,self.tabs.count-1)]];
}
- (void)showTools {
    if(self.closed||self.presentedViewController)return;
    UIAlertController *menu=[UIAlertController alertControllerWithTitle:[self label:@"Tiện ích mở rộng" en:@"Extensions"]
        message:nil preferredStyle:UIAlertControllerStyleActionSheet];
    self.toolsPopup=menu;
    __weak typeof(self) weakSelf=self;
    void(^add)(NSString *,UIAlertActionStyle,BOOL,void(^)(TDPrivateBrowser *))=^(NSString *title,UIAlertActionStyle style,BOOL enabled,void(^run)(TDPrivateBrowser *)){
        UIAlertAction *action=[UIAlertAction actionWithTitle:title style:style handler:^(UIAlertAction *a){
            (void)a;TDPrivateBrowser *owner=weakSelf;owner.toolsPopup=nil;if(owner&&!owner.closed&&run){
                // Action-sheet dismissal must finish before opening a second native modal.
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
                    if(!owner.closed&&!owner.presentedViewController)run(owner);
                });
            }
        }];
        action.enabled=enabled;[menu addAction:action];
    };
    BOOL canStart=!self.running&&!self.paused&&!self.web.loading&&self.steps.count>0&&
        [TDOrigin(self.web.URL) isEqualToString:TDOrigin(self.initialURL)];
    add([self label:@"Chạy Auto" en:@"Run Auto"],UIAlertActionStyleDefault,canStart,^(TDPrivateBrowser *o){[o startRecipe];});
    if(self.running)add([self label:@"Tạm dừng" en:@"Pause"],UIAlertActionStyleDefault,self.waiting,^(TDPrivateBrowser *o){[o pauseRecipe];});
    if(self.paused)add([self label:@"Tiếp tục" en:@"Resume"],UIAlertActionStyleDefault,self.web==self.recipeWeb,^(TDPrivateBrowser *o){[o resumeRecipe];});
    if(self.running||self.paused)add([self label:@"Dừng tác vụ" en:@"Stop task"],UIAlertActionStyleDestructive,YES,^(TDPrivateBrowser *o){[o stopRecipe];});
    add([self label:@"Userscript" en:@"Userscript"],UIAlertActionStyleDefault,!self.running&&!self.paused,^(TDPrivateBrowser *o){[o showScriptTools];});
    add([self label:@"Extension bên thứ ba" en:@"Third-party extension"],UIAlertActionStyleDefault,!self.running&&!self.paused,^(TDPrivateBrowser *o){[o showExtensionTools];});
    add([self label:@"Sao chép địa chỉ" en:@"Copy page address"],UIAlertActionStyleDefault,self.web.URL!=nil,^(TDPrivateBrowser *o){
        UIPasteboard.generalPasteboard.string=o.web.URL.absoluteString;
    });
    add([self label:@"Phóng to trang" en:@"Zoom in"],UIAlertActionStyleDefault,self.web.URL!=nil,^(TDPrivateBrowser *o){
        o.web.pageZoom=MIN(2.0,o.web.pageZoom+0.1);
    });
    add([self label:@"Thu nhỏ trang" en:@"Zoom out"],UIAlertActionStyleDefault,self.web.URL!=nil,^(TDPrivateBrowser *o){
        o.web.pageZoom=MAX(0.7,o.web.pageZoom-0.1);
    });
    add([self label:@"Đóng" en:@"Close"],UIAlertActionStyleCancel,YES,nil);
    UIPopoverPresentationController *popover=menu.popoverPresentationController;
    if(popover){popover.sourceView=self.toolsButton;popover.sourceRect=self.toolsButton.bounds;}
    [self presentViewController:menu animated:YES completion:nil];
}
- (void)notice:(NSString *)message {
    if(self.closed)return;
    self.lastTaskStatus=message;[self refreshStatus];
}
- (void)showSubmenu:(UIAlertController *)menu {
    if(self.closed||self.presentedViewController)return;
    UIPopoverPresentationController *popover=menu.popoverPresentationController;
    if(popover){popover.sourceView=self.toolsButton;popover.sourceRect=self.toolsButton.bounds;}
    [self presentViewController:menu animated:YES completion:nil];
}
- (void)afterSheet:(void(^)(void))action {
    __weak typeof(self) weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,400*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        if(weakSelf&&!weakSelf.closed&&!weakSelf.presentedViewController)action();
    });
}
- (void)showScriptTools {
    UIAlertController *menu=[UIAlertController alertControllerWithTitle:@"Userscript"
        message:self.scriptName?:[self label:@"Chưa nhập script" en:@"No imported script"] preferredStyle:UIAlertControllerStyleActionSheet];
    __weak typeof(self) weakSelf=self;
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Nhập file .js" en:@"Import .js"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        [weakSelf afterSheet:^{[weakSelf pickImport:@"script"];}];
    }]];
    UIAlertAction *run=[UIAlertAction actionWithTitle:[self label:@"Chạy thủ công" en:@"Run manually"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        [weakSelf afterSheet:^{[weakSelf confirmScript];}];
    }];
    run.enabled=self.scriptSource.length&&[self.scriptOrigin isEqualToString:TDOrigin(self.web.URL)]&&!self.web.loading;
    [menu addAction:run];
    if(self.scriptSource)[menu addAction:[UIAlertAction actionWithTitle:[self label:@"Gỡ script" en:@"Remove script"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
        weakSelf.scriptSource=nil;weakSelf.scriptOrigin=nil;weakSelf.scriptName=nil;
    }]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Đóng" en:@"Close"] style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (void)showExtensionTools {
    NSString *detail=self.extensionName?:[self label:@"Hỗ trợ extension CSS giới hạn theo website (iOS 18.4+)." en:@"Site-scoped CSS extensions (iOS 18.4+)."];
    UIAlertController *menu=[UIAlertController alertControllerWithTitle:[self label:@"Extension bên thứ ba" en:@"Third-party extension"] message:detail preferredStyle:UIAlertControllerStyleActionSheet];
    __weak typeof(self) weakSelf=self;
    UIAlertAction *install=[UIAlertAction actionWithTitle:[self label:@"Nhập thư mục extension" en:@"Import extension folder"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        [weakSelf afterSheet:^{[weakSelf pickImport:@"extension"];}];
    }];
    install.enabled=self.extensionController!=nil&&!self.extensionLoading&&!self.extensionContext&&TDOrigin(self.web.URL).length>0;
    [menu addAction:install];
    if(self.extensionContext)[menu addAction:[UIAlertAction actionWithTitle:[self label:@"Gỡ extension" en:@"Remove extension"] style:UIAlertActionStyleDestructive handler:^(UIAlertAction *a){
        BOOL removed=[weakSelf removeExtension];[weakSelf notice:removed?[weakSelf label:@"Đã gỡ extension; tải lại trang để bỏ giao diện cũ." en:@"Extension removed; reload to clear existing styles."]:[weakSelf label:@"Không gỡ được; đóng trình duyệt để kết thúc phiên." en:@"Could not unload; close the browser to end the session."]];
    }]];
    [menu addAction:[UIAlertAction actionWithTitle:[self label:@"Đóng" en:@"Close"] style:UIAlertActionStyleCancel handler:nil]];
    [self showSubmenu:menu];
}
- (void)pickImport:(NSString *)kind {
    if(self.closed||self.importPicker||self.running||self.paused||!TDOrigin(self.web.URL).length)return;
    self.importKind=kind;self.importOrigin=TDOrigin(self.web.URL);
    NSArray *types=[kind isEqualToString:@"script"]?@[UTTypeJavaScript,UTTypePlainText]:@[UTTypeFolder];
    UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types asCopy:NO];
    picker.allowsMultipleSelection=NO;picker.delegate=self;self.importPicker=picker;
    [self presentViewController:picker animated:YES completion:nil];
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    if(controller==self.importPicker){self.importPicker=nil;self.importKind=nil;self.importOrigin=nil;}
}
static NSData *TDReadSmallFile(NSURL *url,NSUInteger limit) {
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
    NSString *kind=self.importKind,*origin=self.importOrigin;
    self.importPicker=nil;self.importKind=nil;self.importOrigin=nil;
    NSURL *url=urls.firstObject;
    if(!url||![origin isEqualToString:TDOrigin(self.web.URL)])return;
    BOOL scoped=[url startAccessingSecurityScopedResource];
    if([kind isEqualToString:@"script"]){
        NSData *data=[url.pathExtension.lowercaseString isEqualToString:@"js"]?TDReadSmallFile(url,65536):nil;
        NSString *source=data?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
        if(source.length){
            self.scriptSource=source;self.scriptName=url.lastPathComponent;self.scriptOrigin=origin;
            [self notice:[self label:@"Đã nhập script; chỉ chạy sau khi xác nhận." en:@"Script imported; manual confirmation required."]];
        }else [self notice:[self label:@"File JS không hợp lệ (tối đa 64 KB)." en:@"Invalid JS file (64 KB maximum)."]];
    }else if([kind isEqualToString:@"extension"]){
        [self importCSSFolder:url origin:origin];
    }
    if(scoped)[url stopAccessingSecurityScopedResource];
}
- (void)confirmScript {
    if(self.closed||self.running||self.paused||self.web.loading||!self.scriptSource.length||
       ![self.scriptOrigin isEqualToString:TDOrigin(self.web.URL)])return;
    NSString *source=[self.scriptSource copy],*origin=[self.scriptOrigin copy];
    WKWebView *tab=self.web;NSUInteger epoch=self.documentEpoch;
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:[self label:@"Chạy Userscript?" en:@"Run Userscript?"]
        message:[NSString stringWithFormat:@"%@\n%@\n%@",self.scriptName,origin,[self label:@"Script có thể đọc và thay đổi nội dung trang. Chỉ chạy mã đã kiểm tra trên trang bạn được phép tự động hóa." en:@"Scripts can read and modify this page. Only run reviewed code on sites where you have permission."]] preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Hủy" en:@"Cancel"] style:UIAlertActionStyleCancel handler:nil]];
    __weak typeof(self) weakSelf=self;
    [alert addAction:[UIAlertAction actionWithTitle:[self label:@"Chạy một lần" en:@"Run once"] style:UIAlertActionStyleDefault handler:^(UIAlertAction *a){
        TDPrivateBrowser *o=weakSelf;
        if(!o||o.closed||o.web!=tab||tab.loading||o.documentEpoch!=epoch||![origin isEqualToString:TDOrigin(tab.URL)]||
            UIApplication.sharedApplication.applicationState!=UIApplicationStateActive)return;
        // Separate JS world, no native message handlers or GM/browser APIs.
        [tab evaluateJavaScript:source inFrame:nil inContentWorld:[WKContentWorld worldWithName:@"TeleDriveReviewedScript"]
            completionHandler:^(id result,NSError *error){
                if(!o.closed&&o.web==tab&&o.documentEpoch==epoch)[o notice:error?[o label:@"Script báo lỗi" en:@"Script failed"]:[o label:@"Đã gửi script vào trang" en:@"Script evaluated"]];
            }];
    }]];
    [self presentViewController:alert animated:YES completion:nil];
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
    self.extensionContext=nil;self.extensionName=nil;
    if(self.extensionDirectory)[NSFileManager.defaultManager removeItemAtURL:self.extensionDirectory error:NULL];
    self.extensionDirectory=nil;
    return YES;
}
- (void)importCSSFolder:(NSURL *)folder origin:(NSString *)origin {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 180400
    if(@available(iOS 18.4,*)){
        if(!self.extensionController||self.extensionContext||self.extensionLoading)return;
        NSURL *page=self.web.URL;
        if(!page.host.length||(page.port&&page.port.integerValue!=443))return;
        NSString *match=[NSString stringWithFormat:@"https://%@/*",page.host.lowercaseString];
        NSNumber *dir=nil,*link=nil;
        if(![folder getResourceValue:&dir forKey:NSURLIsDirectoryKey error:NULL]||!dir.boolValue||
           ![folder getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:NULL]||link.boolValue)return;
        NSData *manifestData=TDReadSmallFile([folder URLByAppendingPathComponent:@"manifest.json"],32768);
        id manifest=manifestData?[NSJSONSerialization JSONObjectWithData:manifestData options:0 error:NULL]:nil;
        // Strict CSS-only subset: no background, JS, permissions, wildcards, remote resources or frames.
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
            NSData *data=TDReadSmallFile([folder URLByAppendingPathComponent:file],65536);
            NSString *style=data?[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]:nil;
            if(!style.length){valid=NO;break;}
            resources[file]=data;
        }
        if(!valid){[self notice:[self label:@"Extension không tương thích: chỉ manifest v3 CSS cho miền hiện tại." en:@"Unsupported extension: only manifest v3 CSS for the current host."]];return;}
        NSDictionary *clean=@{@"manifest_version":@3,@"name":name,@"version":version,@"content_scripts":@[@{@"matches":@[match],@"css":[css copy]}]};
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
                if(!o||o.closed||error||!extension||extension.errors.count||extension.requestedPermissions.count||
                    ![origin isEqualToString:TDOrigin(o.web.URL)]){
                    if(o){o.extensionLoading=NO;if(!o.closed)[o notice:[o label:@"Extension không hợp lệ hoặc trang đã thay đổi." en:@"Invalid extension or page changed."]];}[NSFileManager.defaultManager removeItemAtURL:target error:NULL];return;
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
                o.extensionDirectory=target;o.extensionContext=context;o.extensionName=name;o.extensionLoading=NO;
                [o notice:[o label:@"Đã cài extension; tải lại trang để áp dụng." en:@"Extension installed; reload to apply."]];
            });
        }];
        return;
    }
#endif
    [self notice:[self label:@"Cần iOS và SDK 18.4 trở lên." en:@"Requires iOS and SDK 18.4 or later."]];
}
- (void)applicationResigned:(NSNotification *)notification {(void)notification;[self closeBrowser];}
- (void)dealloc {[[NSNotificationCenter defaultCenter] removeObserver:self];}
- (void)finish:(NSString *)message {
    self.running=NO;self.paused=NO;self.waiting=NO;self.generation++;
    [self.waitTimer invalidate];self.waitTimer=nil;self.waitRemaining=0;self.recipeWeb=nil;
    self.lastTaskStatus=message;[self refreshStatus];
}
- (void)stopRecipe {
    [self finish:[self label:@"Đã dừng" en:@"Stopped"]];
    if(!self.closed)[self.pendingConfirmation dismissViewControllerAnimated:NO completion:nil];self.pendingConfirmation=nil;
}
- (void)closeBrowser {
    if(self.closed)return;
    self.closed=YES;[self stopRecipe];
    self.toolsPopup=nil;self.importPicker.delegate=nil;self.importPicker=nil;
    [self removeExtension];self.scriptSource=nil;self.scriptOrigin=nil;self.scriptName=nil;
    for(WKWebView *tab in self.tabs){[tab stopLoading];tab.navigationDelegate=nil;tab.UIDelegate=nil;[tab removeFromSuperview];}
    [self.tabs removeAllObjects];self.web=nil;self.dataStore=nil;self.processPool=nil;self.extensionController=nil;
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    if(currentBrowser==self)currentBrowser=nil;
    UIViewController *host=self.presentingViewController;
    [host dismissViewControllerAnimated:NO completion:nil];
}
- (void)stopForActiveNavigation {if(self.web==self.recipeWeb)[self stopRecipe];}
- (void)back {[self stopForActiveNavigation];if(self.web.canGoBack)[self.web goBack];}
- (void)forward {[self stopForActiveNavigation];if(self.web.canGoForward)[self.web goForward];}
- (void)reload {[self stopForActiveNavigation];[self.web reload];}
- (BOOL)textFieldShouldReturn:(UITextField *)field {
    NSURL *url=TDHTTPS(field.text?:@"");if(!url){self.status.text=[self label:@"Chỉ hỗ trợ HTTPS" en:@"HTTPS only"];return NO;}
    [self stopForActiveNavigation];[field resignFirstResponder];[self.web loadRequest:[NSURLRequest requestWithURL:url]];return YES;
}
- (BOOL)valid:(NSUInteger)token {
    return self.running&&!self.paused&&!self.closed&&self.generation==token&&self.web==self.recipeWeb&&!self.web.loading&&
       [TDOrigin(self.web.URL) isEqualToString:self.approvedOrigin]&&
       UIApplication.sharedApplication.applicationState==UIApplicationStateActive;
}
- (void)startRecipe {
    if(self.running||self.paused||self.web.loading||!self.steps.count||self.closed)return;
    if(![TDOrigin(self.web.URL) isEqualToString:TDOrigin(self.initialURL)]){
        self.status.text=[self label:@"Chỉ chạy trên miền HTTPS đã chọn ban đầu" en:@"Run only on the original approved HTTPS origin"];return;
    }
    self.approvedOrigin=TDOrigin(self.web.URL);if(!self.approvedOrigin.length)return;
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
            if(owner.presentedViewController){[owner pauseRecipe];return;}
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
    if(!self.paused||!self.waiting||self.web!=self.recipeWeb||self.web.loading||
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
        [self presentViewController:alert animated:YES completion:nil];
    }else [self stopRecipe];
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url=action.request.URL;
    // Never open native/app/file schemes or give arbitrary websites access to the host app.
    BOOL allowed=TDHTTPS(url.absoluteString?:@"")!=nil;
    if(web==self.recipeWeb&&(action.targetFrame.isMainFrame||!action.targetFrame)){[self stopRecipe];}
    decisionHandler(allowed?WKNavigationActionPolicyAllow:WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)nav {
    if(web==self.web)self.documentEpoch++;
    if(web==self.recipeWeb)[self stopRecipe];
    if(web==self.web&&!self.running&&!self.paused){self.lastTaskStatus=nil;[self refreshStatus];}
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)nav {
    if(web==self.web)self.address.text=web.URL.absoluteString;
    [self refreshTabs];[self refreshStatus];
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    if(web==self.recipeWeb)[self finish:[self label:@"Không tải được trang" en:@"Page load failed"]];
    else if(web==self.web&&!self.running&&!self.paused){self.lastTaskStatus=[self label:@"Không tải được trang" en:@"Page load failed"];[self refreshStatus];}
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)nav withError:(NSError *)error {
    [self webView:web didFailProvisionalNavigation:nav withError:error];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if(web==self.recipeWeb)[self finish:[self label:@"Trang đã dừng; hãy tải lại" en:@"Page stopped; reload to continue"]];
    else if(web==self.web&&!self.running&&!self.paused){self.lastTaskStatus=[self label:@"Trang đã dừng; hãy tải lại" en:@"Page stopped; reload to continue"];[self refreshStatus];}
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
