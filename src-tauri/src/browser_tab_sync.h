#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

typedef NS_ENUM(NSUInteger, TDTabSyncAction) {
    TDTabSyncOpen, TDTabSyncReload, TDTabSyncBack, TDTabSyncForward
};

// Main-thread, in-memory group. Isolated, opt-in UI state sync; no privileged page bridge.
@interface TDTabSync : NSObject
@property(nonatomic,weak,readonly) WKWebView *leader;
@property(nonatomic,readonly,getter=isActive) BOOL active;
@property(nonatomic,assign) BOOL navigationEnabled;
@property(nonatomic,assign) BOOL scrollEnabled;
@property(nonatomic,assign) BOOL linksEnabled;
@property(nonatomic,assign) BOOL controlsEnabled;
@property(nonatomic,assign) BOOL accountActionsEnabled;
// Receives an account-navigation proposal; never executes without native approval.
@property(nonatomic,copy) void (^accountActionProposal)(NSString *kind, NSUInteger count, void (^approve)(void));
@property(nonatomic,readonly) NSUInteger targetCount;
@property(nonatomic,readonly) NSArray<WKWebView *> *selectedTabs;
- (void)setLeaderTab:(WKWebView *)tab;
- (BOOL)containsTarget:(WKWebView *)tab;
- (void)toggleTarget:(WKWebView *)tab;
- (void)selectAllFrom:(NSArray<WKWebView *> *)tabs;
- (BOOL)start;
- (void)pause;
- (void)reset;
- (void)removeTab:(WKWebView *)tab;
- (void)recordGET:(WKWebView *)tab;
- (NSUInteger)mirrorAction:(TDTabSyncAction)action source:(WKWebView *)source URL:(NSURL *)url;
- (NSUInteger)mirrorLinkFrom:(WKWebView *)source URL:(NSURL *)url;
- (void)mirrorScrollFrom:(WKWebView *)source;
// Called only for an active foreground leader, after load or explicit start.
- (void)pollControlsFrom:(WKWebView *)source;
- (void)invalidateControlCapture;
- (void)installAccountActionHandler:(WKUserContentController *)controller;
- (void)armAccountActionsFrom:(WKWebView *)source;
- (void)invalidateAccountActionArm;
@end
