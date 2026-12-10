#import "browser_tab_sync.h"

static BOOL TDGroupURL(NSURL *url) {
    NSURLComponents *c=url?[NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO]:nil;
    // Never fan out URL parameters/fragments (which may contain login or one-time tokens).
    return [c.scheme.lowercaseString isEqual:@"https"]&&c.host.length&&!c.user&&!c.password&&!c.query&&!c.fragment;
}
static BOOL TDSameOrigin(NSURL *a,NSURL *b) {
    return a&&b&&[a.scheme.lowercaseString isEqual:b.scheme.lowercaseString]&&
        [a.host.lowercaseString isEqual:b.host.lowercaseString]&&[(a.port?:@443) isEqual:(b.port?:@443)];
}
@interface TDTabSync ()
@property(nonatomic,weak,readwrite) WKWebView *leader;
@property(nonatomic,readwrite,getter=isActive) BOOL active;
@property(nonatomic,strong) NSHashTable<WKWebView *> *targets;
@property(nonatomic,strong) NSMapTable<WKWebView *,NSHashTable<WKBackForwardListItem *> *> *getItems;
@property(nonatomic,assign) CFTimeInterval lastScroll;
@end
@implementation TDTabSync
- (instancetype)init {
    if((self=[super init])){
        _targets=[NSHashTable weakObjectsHashTable];_getItems=[NSMapTable weakToStrongObjectsMapTable];
        _navigationEnabled=YES;_scrollEnabled=YES;_linksEnabled=NO;
    }
    return self;
}
- (NSUInteger)targetCount {return self.targets.allObjects.count;}
- (NSArray<WKWebView *> *)selectedTabs {return self.targets.allObjects;}
- (void)setLeaderTab:(WKWebView *)tab {
    [self pause];self.leader=tab;if(tab)[self.targets removeObject:tab];
}
- (BOOL)containsTarget:(WKWebView *)tab {return tab&&[self.targets containsObject:tab];}
- (void)toggleTarget:(WKWebView *)tab {
    if(!tab||tab==self.leader)return;
    [self pause];
    if([self.targets containsObject:tab])[self.targets removeObject:tab];else [self.targets addObject:tab];
}
- (void)selectAllFrom:(NSArray<WKWebView *> *)tabs {
    [self pause];[self.targets removeAllObjects];
    for(WKWebView *tab in tabs)if(tab!=self.leader)[self.targets addObject:tab];
}
- (BOOL)start {
    self.active=self.leader!=nil&&self.targetCount>0&&(self.navigationEnabled||self.scrollEnabled||self.linksEnabled);
    self.lastScroll=0;return self.active;
}
- (void)pause {self.active=NO;self.lastScroll=0;}
- (void)reset {[self pause];self.leader=nil;[self.targets removeAllObjects];}
- (void)removeTab:(WKWebView *)tab {
    if(!tab)return;
    if(tab==self.leader)[self reset];else [self.targets removeObject:tab];
    [self.getItems removeObjectForKey:tab];if(!self.targetCount)[self pause];
}
- (void)recordGET:(WKWebView *)tab {
    WKBackForwardListItem *item=tab.backForwardList.currentItem;
    if(!item||!TDGroupURL(item.URL))return;
    NSHashTable *items=[self.getItems objectForKey:tab];
    if(!items){items=[NSHashTable hashTableWithOptions:NSPointerFunctionsStrongMemory|NSPointerFunctionsObjectPointerPersonality];[self.getItems setObject:items forKey:tab];}
    // Keep a bounded set of verified GET history items, compared by identity.
    if(items.count>=128)[items removeAllObjects];
    [items addObject:item];
}
- (BOOL)canMirror:(WKWebView *)source {
    return self.active&&source&&source==self.leader&&!source.hidden;
}
- (NSUInteger)mirrorAction:(TDTabSyncAction)action source:(WKWebView *)source URL:(NSURL *)url {
    if(![self canMirror:source]||!self.navigationEnabled)return 0;
    if(action==TDTabSyncOpen&&!TDGroupURL(url))return 0;
    NSUInteger count=0;
    for(WKWebView *target in self.targets.allObjects){
        if(target==source)continue;
        if(action==TDTabSyncOpen){
            [target stopLoading];[target loadRequest:[NSURLRequest requestWithURL:url]];count++;continue;
        }
        if(target.loading)continue;
        WKBackForwardListItem *item=action==TDTabSyncBack?target.backForwardList.backItem:action==TDTabSyncForward?target.backForwardList.forwardItem:target.backForwardList.currentItem;
        if(!item||!TDGroupURL(item.URL)||![[self.getItems objectForKey:target] containsObject:item])continue;
        // Only navigate history entries observed as completed GETs, not arbitrary form submissions.
        if(action==TDTabSyncReload)[target reload];else [target goToBackForwardListItem:item];
        count++;
    }
    return count;
}
- (NSUInteger)mirrorLinkFrom:(WKWebView *)source URL:(NSURL *)url {
    if(![self canMirror:source]||!self.linksEnabled||!TDGroupURL(url)||!TDSameOrigin(source.URL,url))return 0;
    NSUInteger count=0;
    for(WKWebView *target in self.targets.allObjects){
        if(target==source||target.loading||![target.URL isEqual:source.URL])continue;
        [target loadRequest:[NSURLRequest requestWithURL:url]];count++;
    }
    return count;
}
- (void)mirrorScrollFrom:(WKWebView *)source {
    if(![self canMirror:source]||!self.scrollEnabled||source.loading||!TDGroupURL(source.URL))return;
    CFTimeInterval now=NSProcessInfo.processInfo.systemUptime;if(now-self.lastScroll<0.045)return;self.lastScroll=now;
    UIScrollView *s=source.scrollView;
    CGFloat top=s.adjustedContentInset.top,bottom=s.adjustedContentInset.bottom;
    CGFloat span=MAX(0,s.contentSize.height-s.bounds.size.height+top+bottom);
    if(span<=0)return;
    CGFloat progress=MIN(1,MAX(0,(s.contentOffset.y+top)/span));
    for(WKWebView *target in self.targets.allObjects){
        if(target==source||target.loading||![target.URL isEqual:source.URL])continue;
        UIScrollView *t=target.scrollView;
        CGFloat tTop=t.adjustedContentInset.top;
        CGFloat tSpan=MAX(0,t.contentSize.height-t.bounds.size.height+tTop+t.adjustedContentInset.bottom);
        if(tSpan>0)[t setContentOffset:CGPointMake(t.contentOffset.x,progress*tSpan-tTop) animated:NO];
    }
}
@end
