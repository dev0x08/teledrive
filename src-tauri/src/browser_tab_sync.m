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
@property(nonatomic,assign) NSUInteger controlsGeneration;
@property(nonatomic,assign) BOOL controlsBusy;
@end
@implementation TDTabSync
- (instancetype)init {
    if((self=[super init])){
        _targets=[NSHashTable weakObjectsHashTable];_getItems=[NSMapTable weakToStrongObjectsMapTable];
        _navigationEnabled=YES;_scrollEnabled=YES;_linksEnabled=NO;_controlsEnabled=NO;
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
    self.active=self.leader!=nil&&self.targetCount>0&&(self.navigationEnabled||self.scrollEnabled||self.linksEnabled||self.controlsEnabled);
    self.lastScroll=0;self.controlsGeneration++;self.controlsBusy=NO;return self.active;
}
- (void)invalidateControlCapture {self.controlsGeneration++;self.controlsBusy=NO;}
- (void)pause {self.active=NO;self.lastScroll=0;[self invalidateControlCapture];}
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
    return self.active&&source&&source==self.leader&&!source.hidden&&UIApplication.sharedApplication.applicationState==UIApplicationStateActive;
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
- (void)pollControlsFrom:(WKWebView *)source {
    if(![self canMirror:source]||!self.controlsEnabled||source.loading||self.controlsBusy||!TDGroupURL(source.URL))return;
    // The website must opt in per element using a stable data-teledrive-sync ID.
    // Only final UI state is copied, never the actual click or submitted data.
    NSString *capture=@"const allowed = el => {\n  if (!el || el.closest('form,[contenteditable=true]')) return null;\n  const id=el.getAttribute('data-teledrive-sync');\n  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || document.querySelectorAll('[data-teledrive-sync=\"'+id+'\"]').length!==1) return null;\n  if (el instanceof HTMLDetailsElement) return {id,kind:'details',value:el.open};\n  if (el instanceof HTMLInputElement && !el.form && !el.name && !el.disabled &&\n      (el.type==='checkbox'||el.type==='radio')) return {id,kind:el.type,value:el.checked};\n  if (el instanceof HTMLSelectElement && !el.form && !el.name && !el.disabled && !el.multiple && el.options.length<=100 &&\n      el.selectedIndex>=0 && !el.options[el.selectedIndex].disabled) return {id,kind:'select',value:el.selectedIndex,count:el.options.length};\n  return null;\n};\nif (location.href!==expectedURL || window!==window.top) return [];\nlet state=globalThis.__tdSyncControls;\nif (!state || state.token!==token) {\n  if(state) { document.removeEventListener('click',state.listener,true); document.removeEventListener('change',state.listener,true); }\n  state={token,queue:new Map(),listener:null};\n  state.listener=e=>{\n    if(!e.isTrusted || !e.target || !(e.target instanceof Element)) return;\n    let el=e.target.closest('[data-teledrive-sync]');\n    if(e.type==='click' && (!el || !(el instanceof HTMLDetailsElement) || !e.target.closest('summary'))) return;\n    if(e.type==='change' && (!el || el instanceof HTMLDetailsElement)) return;\n    const active=state;\n    setTimeout(()=>{\n      if(globalThis.__tdSyncControls!==active || location.href!==expectedURL) return;\n      const value=allowed(el);\n      if(value){ if(active.queue.size>=20&&!active.queue.has(value.id)) return;active.queue.set(value.id,value); }\n    },0);\n  };\n  document.addEventListener('click',state.listener,true); document.addEventListener('change',state.listener,true);\n  globalThis.__tdSyncControls=state;\n  return [];\n}\nconst result=Array.from(state.queue.values());state.queue.clear();return result;\n";
    NSString *apply=@"const allowed = el => {\n  if (!el || el.closest('form,[contenteditable=true]')) return null;\n  const id=el.getAttribute('data-teledrive-sync');\n  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || document.querySelectorAll('[data-teledrive-sync=\"'+id+'\"]').length!==1) return null;\n  if (el instanceof HTMLDetailsElement) return {id,kind:'details',value:el.open};\n  if (el instanceof HTMLInputElement && !el.form && !el.name && !el.disabled &&\n      (el.type==='checkbox'||el.type==='radio')) return {id,kind:el.type,value:el.checked};\n  if (el instanceof HTMLSelectElement && !el.form && !el.name && !el.disabled && !el.multiple && el.options.length<=100 &&\n      el.selectedIndex>=0 && !el.options[el.selectedIndex].disabled) return {id,kind:'select',value:el.selectedIndex,count:el.options.length};\n  return null;\n};\nif(location.href!==expectedURL || window!==window.top || !Array.isArray(changes)) return 0;\nlet count=0;\nfor(const change of changes.slice(0,20)){\n  if(!change || typeof change.id!=='string' || !/^[A-Za-z0-9_-]{1,64}$/.test(change.id)) continue;\n  const el=document.querySelector('[data-teledrive-sync=\"'+change.id+'\"]');\n  const current=allowed(el);\n  if(!current || current.kind!==change.kind) continue;\n  // Set UI properties only. No synthetic click, input, change, submit or pointer event.\n  if(current.kind==='select'){\n    if(current.count!==change.count || !Number.isInteger(change.value) || change.value<0 || change.value>=el.options.length || el.options[change.value].disabled) continue;\n    el.selectedIndex=change.value;\n  }else{\n    if(typeof change.value!=='boolean') continue;\n    if(current.kind==='details') el.open=change.value;else el.checked=change.value;\n  }\n  count++;\n}\nreturn count;\n";
    NSURL *url=source.URL;NSUInteger generation=self.controlsGeneration;
    self.controlsBusy=YES;
    WKContentWorld *world=[WKContentWorld worldWithName:@"TeleDriveTabSyncControls"];
    __weak typeof(self) weakSelf=self;
    __weak WKWebView *weakSource=source;
    [source callAsyncJavaScript:capture arguments:@{@"expectedURL":url.absoluteString,@"token":[NSString stringWithFormat:@"%lu",(unsigned long)generation]} inFrame:nil inContentWorld:world completionHandler:^(id result,NSError *error){
        TDTabSync *owner=weakSelf;WKWebView *leader=weakSource;
        if(!owner||owner.controlsGeneration!=generation)return;
        owner.controlsBusy=NO;
        if(error||![owner canMirror:leader]||!owner.controlsEnabled||leader.loading||![leader.URL isEqual:url]||
           ![result isKindOfClass:NSArray.class]||![result count]||[result count]>20)return;
        NSMutableArray *changes=[NSMutableArray array];
        for(id row in result){
            if(![row isKindOfClass:NSDictionary.class]||![row[@"id"] isKindOfClass:NSString.class]||[row[@"id"] length]>64||
               ![@[@"details",@"checkbox",@"radio",@"select"] containsObject:row[@"kind"]]||![row[@"value"] isKindOfClass:NSNumber.class])continue;
            [changes addObject:row];
        }
        if(!changes.count)return;
        for(WKWebView *target in owner.selectedTabs){
            if(target==leader||target.loading||![target.URL isEqual:url])continue;
            [target callAsyncJavaScript:apply arguments:@{@"expectedURL":url.absoluteString,@"changes":changes} inFrame:nil inContentWorld:world completionHandler:nil];
        }
    }];
}

@end
