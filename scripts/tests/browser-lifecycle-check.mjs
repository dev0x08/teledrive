import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL('../../src-tauri/src/'+path, import.meta.url), 'utf8');
const native = read('private_browser.m');
const sync = read('browser_tab_sync.m');
const proxy = read('browser_secure_proxy.m');
const part = (start, end) => {
  const i = native.indexOf(start);
  assert.ok(i >= 0, start);
  const j = end ? native.indexOf(end, i+start.length) : native.length;
  assert.ok(j > i, end);
  return native.slice(i,j);
};
test('single master state, no account-specific bridge', () => {
  assert.match(sync, /self\.active=self\.leader!=nil&&self\.targetCount>0/);
  assert.doesNotMatch(sync, /accountActionsEnabled|navigationEnabled|controlsEnabled|linksEnabled|tdAccountAction/);
  assert.doesNotMatch(native, /accountActionProposal/);
});
test('all mirror entry points check group activity', () => {
  for (const name of ['mirrorAction:', 'mirrorLinkFrom:', 'mirrorScrollFrom:', 'pollControlsFrom:']) {
    const i = sync.indexOf(name);
    assert.ok(i>=0);
    assert.ok(sync.slice(i,i+400).includes('[self canMirror:source]'), name);
  }
  assert.ok(native.includes('!self.tabOverview&&!self.address.isFirstResponder&&![self activeBrowserModal]'));
});
test('document replacement and termination clear stale execution', () => {
  assert.ok(part('- (void)webView:(WKWebView *)web didStartProvisionalNavigation:', '- (void)webView:(WKWebView *)web didFinishNavigation:').includes('if(web==self.executingScriptWeb){self.scriptRunToken++;self.scriptInFlight=NO'));
  assert.ok(part('- (void)webViewWebContentProcessDidTerminate:').includes('[self.tabSync invalidateControlCapture];self.documentEpoch++;self.autoScriptQueue=nil;'));
});
test('stop script does not call reload on potentially submitted forms', () => {
  const stop = part('- (void)stopScriptExecution {','- (void)showExtensionManager {');
  assert.ok(stop.includes('[tab loadRequest:[NSURLRequest requestWithURL:safeURL]]'));
  assert.ok(stop.includes('[self closeSpecificTab:tab]'));
  assert.ok(!stop.includes('[tab reload]'));
});
test('extension and data clearing lifecycle guards', () => {
  assert.ok(native.includes('o.scriptInFlight||![o.extensionLibrary containsObject:record]||error'));
  assert.ok(native.includes('self.syncButton.enabled=NO;self.backButton.enabled=NO'));
  assert.ok(native.includes('self.clearingBrowserData||self.tabSync.isActive||self.tabOverview||'));
});
test('embedded control synchronization scripts parse as JavaScript', () => {
  for (const name of ['capture','apply']) {
    const prefix = 'NSString *'+name+'=@';
    const i = sync.indexOf(prefix);
    assert.ok(i>=0);
    const line = sync.slice(i+prefix.length).split('\n')[0];
    assert.ok(line.endsWith(';'));
    assert.doesNotThrow(()=>new Function(JSON.parse(line.slice(0,-1))));
  }
});

test('URL package downloads are isolated, bounded and HTTPS-only', () => {
  assert.ok(native.includes('NSURL *url=TDPackageHTTPS(raw)'));
  assert.ok(native.includes('!TDHTTPS(request.URL.absoluteString)'));
  assert.ok(native.includes('++self.redirects>5'));
  assert.ok(native.includes('config.HTTPShouldSetCookies=NO;config.HTTPCookieStorage=nil;config.URLCredentialStorage=nil'));
  assert.ok(native.includes('NSURLSessionAuthChallengeCancelAuthenticationChallenge'));
  assert.ok(native.includes('response.expectedContentLength>(int64_t)self.limit'));
  assert.ok(native.includes('data.length>self.limit-self.bytes.length'));
  assert.ok(native.includes('[mime isEqual:@"text/html"]'));
});
test('URL import uses shared validators and cancels stale downloads', () => {
  assert.ok(native.includes('showPackageImportChoices:scriptImport?@"script":@"extension"'));
  assert.ok(native.includes('[o showURLImport:kind]'));
  assert.ok(native.includes('[owner importExtensionData:data origin:origin]'));
  assert.ok(native.includes('[owner saveImportedScript:scriptData name:url.lastPathComponent'));
  assert.ok(native.includes('owner.web!=tab||owner.documentEpoch!=epoch'));
  assert.ok(native.includes('if(web==self.web){[self cancelURLImport];[self cancelFileImport];self.documentEpoch++'));
  assert.ok(native.includes('self.foregroundInactive=YES;[self stopPageProgress];[self.noticeQueue removeAllObjects];\n    [self cancelURLImport]'));
  assert.ok(native.includes('[trim hasPrefix:@"<"]'));
});

test('Files import separates archive copy and folder open modes', () => {
  assert.ok(native.includes('[types addObject:UTTypeZIP]'));
  assert.ok(native.includes('if(folder)[types addObject:UTTypeFolder]'));
  assert.ok(native.includes('typeWithFilenameExtension:@"crx" conformingToType:UTTypeData'));
  assert.ok(native.includes('initForOpeningContentTypes:types asCopy:!folder'));
  assert.ok(native.includes('coordinateReadingItemAtURL:url'));
  assert.ok(native.includes('Hãy chọn tệp .js hoặc .user.js.'));
  assert.ok(native.includes('Hãy chọn tệp .zip, .crx hoặc thư mục Extension.'));
  assert.ok(native.includes('files=[snapshot copy];return;'));
  assert.ok(!native.includes('Chọn thư mục Extension'));
  assert.ok(!native.includes('openFilePicker:'));
});
test('Files callback retains selection until dismissal and foreground activation', () => {
  assert.ok(native.includes('self.pendingImportURL=url;self.pendingImportReady=NO'));
  assert.ok(native.includes('!self.pendingImportURL||!self.pendingImportReady||self.foregroundInactive'));
  assert.ok(native.includes('o.pendingImportReady=YES;[o completeFileImport]'));
  assert.ok(native.includes('[self completeFileImport];\n    // WebKit may suspend'));
  assert.ok(native.includes('if(self.pendingImportScope)[self.pendingImportURL stopAccessingSecurityScopedResource]'));
  assert.ok(native.includes('!tab||self.web!=tab||![origin isEqualToString:TDOrigin(tab.URL)]'));
});

test('import results and pending task scheduling are scoped', () => {
  assert.ok(native.includes('[owner notice:message];return;'));
  assert.ok(!native.includes('showFileImportResult'));
  assert.ok(native.includes('owner.web!=tab||owner.documentEpoch!=epoch'));
  assert.ok(native.includes('self.noticeQueue.firstObject[@"epoch"]'));
  assert.ok(native.includes('presenter.presentedViewController.isBeingDismissed'));
  assert.ok(native.includes('self.importPicker||self.pendingImportURL||self.fileReadInFlight||self.packageDownload||self.extensionLoading||self.scriptInFlight'));
});
test('extension activation and source editing revalidate state', () => {
  assert.ok(native.includes('o.web!=activationTab||o.documentEpoch!=activationEpoch'));
  assert.ok(native.includes('(!css&&[trim hasPrefix:@"<"])'));
  assert.ok(native.includes('updated[@"automatic"]=@NO;[updated removeObjectForKey:@"automaticEligible"]'));
});
test('library rejects malformed or duplicate package records without overwriting', () => {
  assert.ok(native.includes('[seenIDs containsObject:row[@"id"]]'));
  assert.ok(native.includes('(!row[@"extensionManifest"]||[row[@"extensionManifest"] isKindOfClass:NSDictionary.class])'));
  assert.ok(native.includes('if(!valid){self.libraryURL=nil;continue;}'));
  assert.ok(native.includes('if(!self.libraryURL)return NO;'));
});
test('running script is identified and can be stopped from its record', () => {
  assert.ok(native.includes('o.executingScriptID=record[@"id"]'));
  assert.ok(native.includes('owner.executingScriptID=nil'));
  assert.ok(native.includes('BOOL executing=self.scriptInFlight&&[record[@"id"] isEqual:self.executingScriptID]'));
  assert.ok(native.includes('[o stopScriptExecution]'));
});

test('file provider work runs off main and stale results are discarded',()=>{
  assert.ok(native.includes('dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0)'));
  assert.ok(native.includes('[self.fileReadCoordinator cancel]'));
  assert.ok(native.includes('owner.fileReadGeneration!=generation'));
  assert.ok(native.includes('if(scoped)[url stopAccessingSecurityScopedResource]'));
  assert.ok(native.includes('if(self.fileReadInFlight)[self cancelFileImport]'));
});
test('cooperative pause uses opt-in and the active script world',()=>{
  assert.ok(native.includes('o.executingScriptCooperative=[meta[@"teledrive-pause"] isEqual:@"cooperative"]'));
  assert.ok(native.includes('c.token===runToken&&c.control.setPaused(paused)'));
  assert.ok(native.includes('!self.executingScriptCooperative||self.scriptPauseChanging'));
  assert.ok(native.includes('Yêu cầu tạm dừng tại checkpoint tiếp theo'));
});

test('script enable preserves separate manual execution preference',()=>{
  const menu=part('- (void)showScriptRecord:(NSDictionary *)record {','- (void)showExtensionTools {');
  const toggle=part('- (void)setScriptEnabled:(BOOL)enabled record:(NSDictionary *)record {','- (void)showScriptRecord:(NSDictionary *)record {');
  assert.ok(!menu.includes('Bật tự chạy trên website này'));
  assert.ok(!menu.includes('Tắt tự chạy'));
  assert.ok(menu.includes('[o setScriptEnabled:YES record:record]'));
  assert.ok(menu.includes('[o setScriptEnabled:NO record:record]'));
  assert.ok(toggle.includes('updated[@"enabled"]=@(enabled)'));
  assert.ok(toggle.includes('updated[@"automatic"]=@(enabled&&![record[@"manualOnly"] boolValue]&&[self scriptSupportsAutomaticRun:record])'));
  assert.ok(toggle.includes('[self autoScriptQueue removeObject:record[@"id"]]') || toggle.includes('[self.autoScriptQueue removeObject:record[@"id"]]'));
  assert.ok(toggle.includes('[self stopScriptExecution]'));
});

test('pause action changes label and semantic color in place',()=>{
  const panel=part('- (void)refreshRunningScriptPanel:(TDBrowserList *)list record:(NSDictionary *)record {','- (void)showScriptRecord:(NSDictionary *)record {');
  assert.ok(panel.includes('resume?[self label:@"Tiếp tục" en:@"Resume"]:[self label:@"Tạm dừng" en:@"Pause"]'));
  assert.ok(panel.includes('resume?UIColor.systemGreenColor:UIColor.systemOrangeColor'));
  assert.ok(panel.includes('Đang chờ checkpoint'));
  assert.ok(panel.includes('Đã tạm dừng'));
  assert.ok(panel.includes('[list.tableView reloadData]'));
  assert.ok(native.includes('o.scriptPauseRevision!=revision'));
  assert.ok(native.includes('c.control.state()'));
});

test('package diagnostics runs in settings using isolated WebKit and shared execution body',()=>{
  const diag=part('@interface TDPackageSelfTest','@interface TDPrivateBrowser');
  assert.ok(native.includes('else if([action isEqual:@"diagnostics"]){TDPackageSelfTest'));
  assert.ok(native.includes('NSString *body=TDUserscriptBody(source)'));
  assert.ok(diag.includes('config.websiteDataStore=WKWebsiteDataStore.nonPersistentDataStore'));
  assert.ok(diag.includes('callAsyncJavaScript:TDUserscriptBody(source)'));
  assert.ok(diag.includes('TDUnpackBrowserArchive(zip)'));
  assert.ok(diag.includes('TDUnpackBrowserArchive(crx)'));
  assert.ok(diag.includes('loadExtensionContext:context'));
  assert.ok(diag.includes('getComputedStyle(document.getElementById'));
  assert.ok(diag.includes('o.generation!=token'));
  assert.ok(diag.includes('30*NSEC_PER_SEC'));
  assert.ok(diag.includes('UIPasteboard.generalPasteboard.string'));
  assert.ok(!diag.includes('self.scriptLibrary'));
  assert.ok(!diag.includes('self.extensionLibrary'));
});

test('page progress uses actual WebKit loading state without resizing web content',()=>{
  const progress=part('- (void)refreshPageProgress {','- (void)capturePreview:');
  assert.ok(progress.includes('active&&active.loading'));
  assert.ok(progress.includes('active.estimatedProgress'));
  assert.ok(progress.includes('tab.estimatedProgress'));
  assert.ok(progress.includes('self.pageProgress.hidden=!loading'));
  assert.ok(native.includes('[self.pageProgress.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor]'));
  assert.ok(native.includes('[self.pageProgress.heightAnchor constraintEqualToConstant:2]'));
  assert.ok(native.includes('self.pageProgress.userInteractionEnabled=NO'));
  assert.ok(native.includes('[self stopPageProgress]'));
});
test('tab thumbnails are real snapshots with stale-request rejection',()=>{
  const capture=part('- (void)capturePreview:(WKWebView *)tab {','- (void)hideTabOverview {');
  assert.ok(capture.includes('takeSnapshotWithConfiguration'));
  assert.ok(capture.includes('[owner.previewRequests objectForKey:tab]!=request'));
  assert.ok(native.includes('[self.previewRequests removeObjectForKey:web]'));
  assert.ok(native.includes('thumb.contentMode=UIViewContentModeScaleAspectFill'));
  assert.ok(native.includes('[card addArrangedSubview:footer];[card addArrangedSubview:preview]'));
  assert.ok(native.includes('if(placeholder)placeholder.text=tab.loading?'));
  assert.ok(native.includes('Chưa có ảnh xem trước'));
});

test('tab sync distinguishes selection, activation and unsupported page state',()=>{
  const panel=part('- (void)refreshTabSync:(TDBrowserList *)list {','- (void)showRecipeEditor {');
  assert.ok(panel.includes('@"toggle":@(active)'));
  assert.ok(panel.includes('Đã chọn tab · chưa bật đồng bộ'));
  assert.ok(panel.includes('Khác trang · không đồng bộ cuộn'));
  assert.ok(panel.includes('URL có tham số · không sao chép'));
  assert.ok(panel.includes('[o startTabSyncControlTimer]'));
  assert.ok(panel.includes('[o refreshTabSync:page];'));
  assert.ok(native.includes('toggle.enabled=![row[@"disabled"] boolValue]'));
  assert.ok(sync.includes('!c.query&&!c.fragment'));
  assert.ok(sync.includes('![target.URL isEqual:source.URL]'));
});

test('tab synchronization has independent controls, membership and clear sections',()=>{
  const panel=part('- (void)refreshTabSync:(TDBrowserList *)list {','- (void)showRecipeEditor {');
  assert.ok(panel.includes('list.sectionLengths=@[@3,@(selectedRows.count),@(availableRows.count),@1]'));
  assert.ok(panel.includes('Tab được đồng bộ'));
  assert.ok(panel.includes('Tab có thể thêm'));
  assert.ok(panel.includes('@"action":@"clear"'));
  assert.ok(panel.includes('NSString *action=row[@"action"]'));
  assert.ok(native.includes('NSUInteger flat=[self flatIndex:index]'));
});
test('viewing a follower does not disable group and only leader can dispatch',()=>{
  const show=part('- (void)showTab:(WKWebView *)tab {','- (WKWebViewConfiguration *)newTabConfiguration {');
  assert.ok(!show.includes('if(self.tabSync.isActive&&tab!=self.tabSync.leader)[self pauseTabSync]'));
  assert.ok(show.includes('[self.tabSync invalidateControlCapture]'));
  assert.ok(show.includes('[self refreshTabSyncButton]'));
  assert.ok(native.includes('self.tabSync.isActive&&self.web==self.tabSync.leader'));
  assert.ok(sync.includes('source==self.leader&&!source.hidden'));
  assert.ok(native.includes('[self.tabSync removeTab:tab];[self.tabSync invalidateControlCapture];\n    [self refreshTabSyncButton];'));
});

test('sync switch survives temporary interruptions without background dispatch',()=>{
  const hide=part('- (void)hideRegion {','- (UIViewController *)activeBrowserModal {');
  const resign=part('- (void)applicationResigned:(NSNotification *)notification {','- (void)applicationBecameActive:(NSNotification *)notification {');
  const activate=part('- (void)applicationBecameActive:(NSNotification *)notification {','- (void)dealloc');
  const timer=part('- (void)startTabSyncControlTimer {','- (void)refreshTabSyncButton {');
  for(const lifecycle of [hide,resign]){
    assert.ok(lifecycle.includes('[self suspendTabSyncTimer]'));
    assert.ok(!lifecycle.includes('[self pauseTabSync]'));
  }
  assert.ok(activate.includes('[self startTabSyncControlTimer]'));
  assert.ok(timer.includes('self.tabSyncControlTimer.isValid'));
  assert.ok(timer.includes('if([owner canSyncTabs])'));
  assert.ok(native.includes('!self.fileReadInFlight&&!self.packageDownload&&!self.extensionLoading&&!self.tabOverview'));
  assert.ok(sync.includes('self.active&&self.targetCount>0&&source&&source==self.leader'));
});
test('membership changes preserve user activation without automatic leader promotion',()=>{
  const methods=sync.slice(sync.indexOf('- (void)setLeaderTab:'),sync.indexOf('- (BOOL)start'));
  assert.ok(!methods.includes('[self pause]'));
  const removal=sync.slice(sync.indexOf('- (void)removeTab:'),sync.indexOf('- (void)recordGET:'));
  assert.ok(removal.includes('if(tab==self.leader)self.leader=nil'));
  assert.ok(!removal.includes('[self pause]'));
  assert.ok(!removal.includes('[self reset]'));
  assert.ok(native.includes('if(!self.tabSync.leader&&!self.tabSync.isActive)'));
  assert.ok(native.includes('Đang bật · thêm tab phụ'));
  assert.ok(native.includes('if(o.tabSync.isActive)[o pauseTabSync]'));
  assert.ok(native.includes('else if([action isEqual:@"clear"]){[o pauseTabSync];[o.tabSync reset]'));
});

test('browser settings put homepage and search first and move history actions inside history',()=>{
  const settings=part('- (void)refreshBrowserSettings:(TDBrowserList *)list {','- (NSURL *)configuredHomeURL {');
  assert.ok(settings.indexOf('@"action":@"home"')<settings.indexOf('@"action":@"search"'));
  assert.ok(settings.indexOf('@"action":@"search"')<settings.indexOf('@"action":@"restore"'));
  assert.ok(!settings.includes('@"action":@"delete"'));
  assert.ok(!settings.includes('Lưu lịch sử truy cập'));
  const history=part('- (void)refreshHistory:(TDBrowserList *)history {','- (void)showDeleteDataFrom:(TDBrowserList *)list {');
  assert.ok(history.includes('@"action":@"save"'));
  assert.ok(history.includes('@"action":@"delete"'));
  assert.ok(history.includes('[o refreshHistory:page]')&&history.includes('[o refreshBrowserSettings:weakSettings]'));
  assert.ok(history.includes('NSArray *seconds=@[@900,@86400,@604800,@0]'));
  assert.ok(!history.includes('clearWebsiteData:'));
  const data=part('- (void)showDeleteDataFrom:(TDBrowserList *)list {','- (void)clearWebsiteData:(BOOL)all from:(TDBrowserList *)list {');
  assert.ok(!data.includes('historyEntries'));
  assert.ok(data.includes('clearWebsiteData:NO'));
  assert.ok(data.includes('clearWebsiteData:YES'));
});

test('secure DNS switch uses only the isolated browser store and restores direct networking',()=>{
  const settings=part('- (void)refreshBrowserSettings:(TDBrowserList *)list {','- (NSURL *)configuredHomeURL {');
  assert.ok(settings.includes('@"action":@"secureProxy"'));
  assert.ok(settings.includes('o.dataStore.proxyConfigurations=configs'));
  assert.ok(settings.includes('self.dataStore.proxyConfigurations=@[]'));
  assert.ok(settings.includes('o.secureProxyGeneration!=token'));
  assert.ok(settings.includes('self.secureProxyEnabled||self.secureProxyStarting'));
  assert.ok(settings.includes('list.sectionLengths=@[@5,@2,@1]'));
  assert.ok(native.includes('[self stopSecureProxy];\n    [self.tabs removeAllObjects]'));
});

test('secure DNS relay is loopback-only authenticated bounded and fail-closed',()=>{
  assert.ok(proxy.includes('nw_parameters_set_local_endpoint(params,nw_endpoint_create_host("127.0.0.1","0"))'));
  assert.ok(proxy.includes('nw_proxy_config_set_failover_allowed(proxy,false)'));
  assert.ok(proxy.includes('nw_privacy_context_require_encrypted_name_resolution(privacy,true,resolver)'));
  assert.ok(proxy.includes('https://cloudflare-dns.com/dns-query'));
  assert.ok(proxy.includes('authCount!=1||!validAuth'));
  assert.ok(proxy.includes('o.tunnels.count>=48'));
  assert.ok(proxy.includes('length>16384'));
  assert.ok(proxy.includes('nw_connection_receive(source,1,65536'));
  assert.ok(proxy.includes('![authority hasSuffix:@":443"]'));
  assert.ok(!proxy.includes('0.0.0.0'));
  assert.ok(!proxy.includes('sec_protocol_options_set_verify_block'));
  assert.ok(proxy.includes('nw_listener_cancel(self.listener)'));
  assert.ok(proxy.includes('for(TDSecureTunnel *t in [self.tunnels.allObjects copy])[t close]'));
});


test('encrypted DNS modes are mutually exclusive with legacy proxy',()=>{
  assert.ok(native.includes('self.secureProxyStarting||self.encryptedDNSMode!=0'));
  assert.ok(native.includes('@"action":@"encryptedDNS"'));
  assert.ok(native.includes('td_browser_dns_stop();'));
  assert.ok(native.includes('@"encryptedDNS":@(self.encryptedDNSMode)'));
});


test('package manager opens dedicated source selection modals',()=>{
  const manager=part('- (void)showExtensionManager {','- (void)showPackageImportChoices:(NSString *)kind {');
  const choice=part('- (void)showPackageImportChoices:(NSString *)kind {','- (void)showImportedFiles:');
  for(const heading of ['Nhập Userscript','Nhập Extension','Userscript đã nhập','Extension đã nhập'])
    assert.ok(manager.includes(heading));
  for(const action of ['importScript','importExtension','scriptRecord','extensionRecord'])
    assert.ok(manager.includes('@"action":@"'+action+'"'));
  assert.ok(manager.includes('list.sectionLengths=lengths;list.sectionTitles=titles'));
  assert.ok(manager.includes('if(self.scriptInFlight){'));
  assert.ok(manager.includes('converted?extensions:scripts'));
  assert.ok(manager.includes('canImportPackage:scriptImport?@"script":@"extension"'));
  assert.ok(manager.includes('[o.scriptLibrary containsObject:record]'));
  assert.ok(manager.includes('[o.extensionLibrary containsObject:record]'));
  assert.ok(!manager.includes('index-5'));
  assert.ok(!manager.includes('@"action":@"file"'));
  assert.ok(manager.includes('showPackageImportChoices:'));
  assert.ok(choice.includes('[self presentBrowserModal:nav]'));
  assert.ok(choice.includes('o.documentEpoch!=epoch'));
  assert.ok(choice.includes('[o pickImport:kind]')&&choice.includes('[o showURLImport:kind]'));
  assert.ok(manager.includes('Chưa có Userscript')&&manager.includes('Chưa có Extension'));
});
test('recipe manager groups actions and hides unavailable task controls',()=>{
  const rows=part('- (void)refreshRecipeLibrary:(TDBrowserList *)list {','- (BOOL)canSyncTabs {');
  const actions=part('- (void)showRecipeEditor {','- (void)showRecipeRecord:');
  assert.ok(rows.includes('if(stoppable){')&&rows.includes('if(resumable)'));
  assert.ok(rows.includes('if(selected)')&&rows.includes('if(selected&&!stoppable)'));
  assert.ok(rows.includes('list.sectionLengths=lengths;list.sectionTitles=titles'));
  assert.ok(actions.includes('page.rows[index]')&&!actions.includes('index-6'));
});
test('CSS manifests include Safari description and retain real validation',()=>{
  const diagnostics=part('- (void)runNativeCSS:(NSDictionary *)files {','- (void)checkCSS:');
  const activation=part('- (void)activateExtension:(NSDictionary *)record {','- (void)applicationResigned:');
  assert.ok(diagnostics.includes('manifest[@"description"]'));
  assert.ok(diagnostics.includes('for(NSError *issue in extension.errors)'));
  assert.ok(diagnostics.includes('extension.requestedPermissions.count'));
  assert.ok(activation.includes('@"description":@"TeleDrive imported CSS extension"'));
  assert.ok(activation.includes('extension.errors.count||extension.requestedPermissions.count'));
  assert.ok(native.includes('getComputedStyle(document.getElementById'));
});


test('navigation failure uses a native full browser content surface, not a status strip or HTML injection',()=>{
  const panel=part('- (void)refreshPageError {','- (void)clearPageFailure:');
  const failed=part('- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {\n    if(web==self.preloadingTab)', '- (void)webView:(WKWebView *)web didFailNavigation:');
  assert.ok(panel.includes('UIScrollView *scroll=[UIScrollView new]'));
  assert.ok(panel.includes('scroll.backgroundColor=TDCyberBase()'));
  assert.ok(panel.includes('scroll.bottomAnchor constraintEqualToAnchor:self.webContainer.bottomAnchor'));
  assert.ok(panel.includes('self.web.accessibilityElementsHidden=YES'));
  assert.ok(panel.includes('Không thể truy cập trang web'));
  assert.ok(panel.includes('NSURLErrorCannotFindHost')&&panel.includes('NSURLErrorNotConnectedToInternet'));
  assert.ok(panel.includes('NSURLErrorSecureConnectionFailed'));
  assert.ok(!panel.includes('loadHTMLString'));
  assert.ok(failed.includes('NSURLErrorCancelled')&&failed.includes('[self recordPageFailure:error web:web retryURL:pendingGet]'));
});
test('error state is per tab, preserves failed address, retries GET only and clears on navigation',()=>{
  const record=part('- (void)recordPageFailure:(NSError *)error web:(WKWebView *)web retryURL:(NSURL *)retryURL {','- (void)retryFailedPage {');
  const reload=part('- (void)reload {','// Local omnibox suggestions.');
  assert.ok(native.includes('self.pageFailures=[NSMapTable weakToStrongObjectsMapTable]'));
  assert.ok(record.includes('forKey:web')&&record.includes('self.address.text=target.absoluteString'));
  assert.ok(native.includes('NSString *failedAddress=[self.pageFailures objectForKey:tab]'));
  assert.ok(native.includes('[self clearPageFailure:web];'));
  assert.ok(reload.includes('requestWithURL:failedURL'));
  assert.ok(reload.includes('else if([self.pageFailures objectForKey:self.web])[self goHome]'));
  assert.ok(native.includes('self.web&&![self.pageFailures objectForKey:self.web]&&self.tabSync.isActive'));
  assert.ok(native.includes('[self.pageFailures removeAllObjects]'));
});

test('pasted HTTP package URLs are upgraded before any network request, never downgraded',()=>{
  const normalize=part('static NSURL *TDPackageHTTPS(NSString *raw) {','// Explicit user-requested package download.');
  assert.ok(normalize.includes('parts.scheme=@"https";parts.port=nil'));
  assert.ok(normalize.includes('parts.port.integerValue!=80'));
  assert.ok(normalize.includes('parts.fragment!=nil'));
  assert.ok(normalize.includes('TDHTTPS(parts.URL.absoluteString'));
  assert.ok(native.includes('if(!TDHTTPS(url.absoluteString))'));
  assert.ok(native.includes('!TDHTTPS(request.URL.absoluteString)'));
  assert.ok(native.includes('NSURLSessionAuthChallengePerformDefaultHandling'));
});
test('browser notices use one queued native popup and never the URL status strip',()=>{
  const notice=part('- (void)notice:(NSString *)message {','- (void)showSubmenu:');
  const status=part('- (void)refreshStatus {','// Native error surface:');
  assert.ok(notice.includes('UIAlertControllerStyleAlert'));
  assert.ok(notice.includes('self.noticeQueue.lastObject'));
  assert.ok(notice.includes('[presenter isKindOfClass:UIAlertController.class]'));
  assert.ok(!notice.includes('lastTaskStatus'));
  assert.ok(status.includes('BOOL progress=(self.running||self.paused)'));
  assert.ok(status.includes('self.status.hidden=!progress'));
  assert.ok(!native.includes('self.lastTaskStatus=message'));
  assert.ok(!native.includes('showFileImportResult'));
  assert.ok(native.includes('[self.noticeQueue removeAllObjects]'));
  assert.ok(native.includes('[self recordPageFailure:error web:web retryURL:pendingGet]'));
});

test('browser tools use grouped native bottom sheet and only available task actions',()=>{
  const tools=part('- (void)showTools {','- (void)notice:');
  assert.ok(tools.includes('UITableViewStyleInsetGrouped'));
  assert.ok(tools.includes('[self presentBrowserModal:nav]'));


  assert.ok(tools.includes('list.sectionLengths=lengths;list.sectionTitles=titles'));
  assert.ok(!tools.includes('UIAlertControllerStyleActionSheet'));
  assert.ok(tools.includes('if(canStart)')&&tools.includes('if(canPause)')&&tools.includes('if(canResume)')&&tools.includes('if(canStop)')&&tools.includes('if(canStopScript)'));
  assert.ok(tools.includes('o.documentEpoch!=epoch')&&tools.includes('o.web!=weakTab'));
  assert.ok(tools.includes('dismissViewControllerAnimated:YES completion:'));
  assert.ok(tools.includes('[o showExtensionManager]'));
  assert.ok(tools.includes('failedAddress.length?failedAddress:tab.URL.absoluteString'));
  assert.ok(!native.includes('toolsPopup'));
});

test('sync toolbar shows persistent group activation and member count without changing the toggle',()=>{
  const button=part('- (void)refreshTabSyncButton {','- (void)mirrorTabAction:');
  assert.ok(button.includes('BOOL enabled=self.tabSync.isActive'));
  assert.ok(button.includes('NSUInteger groupCount=followers+(leader?1:0)'));
  assert.ok(button.includes('enabled?(ready?activeColor:waitingColor):UIColor.clearColor'));
  assert.ok(button.includes('setTitle:enabled?'));
  assert.ok(button.includes('self.web==leader&&followers>0'));
  assert.ok(button.includes('UIAccessibilityTraitSelected'));
  assert.ok(!button.includes('[self.tabSync pause]')&&!button.includes('[self.tabSync start]'));
  assert.ok(native.includes('if(active)status=[NSString stringWithFormat'));
  assert.ok(native.includes('[self refreshPageError];[self refreshTabSyncButton];'));
});

test('newly imported add-ons enable without a second toggle but retain scope checks',()=>{
  const script=part('- (void)saveImportedScript:(NSData *)data name:(NSString *)name origin:(NSString *)origin {','- (BOOL)scriptSupportsAutomaticRun:');
  const css=part('- (void)importExtensionManifest:(NSData *)manifestData readFile:(NSData *(^)(NSString *))readFile origin:(NSString *)origin {','- (BOOL)offerManualContentPackage:');
  const js=part('- (BOOL)offerManualContentPackage:(id)manifest readFile:(NSData *(^)(NSString *))readFile origin:(NSString *)origin match:(NSString *)match {','- (void)activateExtension:(NSDictionary *)record {');
  const activate=part('- (void)activateExtension:(NSDictionary *)record replacingActive:(BOOL)replace {','- (void)applicationResigned:');
  assert.ok(script.includes('@"enabled":@YES')&&script.includes('record[@"automatic"]=@([self scriptSupportsAutomaticRun:record])'));
  assert.ok(script.includes('if(![self saveLibrary])')&&!script.includes('executeScriptRecord:'));
  assert.ok(css.includes('else [self activateExtension:record replacingActive:YES]'));
  assert.ok(js.includes('@"enabled":@YES,@"automatic":@(automaticEligible)'));
  assert.ok(js.includes('Nhập và bật')&&js.includes('owner.documentEpoch!=importEpoch'));
  assert.ok(activate.includes('extension.errors.count||extension.requestedPermissions.count'));
  assert.ok(activate.indexOf('loadExtensionContext:context error:&loadError')<activate.indexOf('unloadExtensionContext:previousContext error:&loadError'));
  assert.ok(activate.includes('o.extensionContext!=previousContext')&&activate.includes('BOOL rolledBack='));
  assert.ok(native.includes('updated[@"automatic"]=@NO;[updated removeObjectForKey:@"automaticEligible"]'));
});

test('all browser add-on menus use public native grouped sheets instead of anchored action sheets',()=>{
  assert.ok(!native.includes('UIAlertControllerStyleActionSheet'));
  assert.ok(!native.includes('popoverPresentationController'));
  const helper=part('- (void)showSubmenu:(TDMenu *)menu {','- (void)afterSheet:');
  assert.ok(helper.includes('UITableViewStyleInsetGrouped'));
  assert.ok(helper.includes('[self presentBrowserModal:nav]'));

  assert.ok(helper.includes('action.style==UIAlertActionStyleCancel'));
  assert.ok(helper.includes('Dữ liệu và gỡ bỏ'));
  assert.ok(helper.includes('!action.enabled||!action.handler'));
  assert.ok(helper.includes('owner.web!=tab||owner.documentEpoch!=epoch'));
  assert.ok(helper.includes('current.web==tab&&current.documentEpoch==epoch'));
  assert.ok(helper.includes('UIAlertControllerStyleAlert'));
  assert.ok(helper.includes('action.handler(action)'));
  const methods=[
    ['- (void)showImportedFiles:(NSDictionary *)record {','- (void)editImportedRecord:'],
    ['- (void)showScriptTools {','- (void)setScriptEnabled:'],
    ['- (void)showScriptRecord:(NSDictionary *)record {','- (void)showExtensionTools {'],
    ['- (void)showExtensionTools {','- (void)showExtensionRecord:(NSDictionary *)record {'],
    ['- (void)showExtensionRecord:(NSDictionary *)record {','- (BOOL)canImportPackage:']
  ];
  for(const [start,end] of methods){
    const menu=part(start,end);
    assert.ok(menu.includes('TDMenu *menu=[TDMenu menuWithTitle:'));
    assert.ok(menu.includes('[self showSubmenu:menu]'));
    assert.ok(!menu.includes('[menu addAction:[UIAlertAction'));
  }
});

test('browser-owned panels use centered content-sized modals, never tall bottom sheets',()=>{
  assert.ok(!native.includes('UIModalPresentationPageSheet'));
  assert.ok(!native.includes('UIModalPresentationFormSheet'));
  assert.ok(!native.includes('sheetPresentationController'));
  const presenter=part('- (void)presentBrowserModal:(UIViewController *)modal {','// FIX: Refresh native labels');
  assert.ok(presenter.includes('UIModalPresentationCustom'));
  assert.ok(presenter.includes('[TDCenteredTransition shared]'));
  assert.ok(presenter.includes('![modal isKindOfClass:UIAlertController.class]'));
  assert.ok(presenter.includes('![modal isKindOfClass:UIDocumentPickerViewController.class]'));
  const center=part('@implementation TDCenteredPresentation','@interface TDCenteredAnimator');
  assert.ok(center.includes('CGRectGetMidX(area)-width/2')&&center.includes('CGRectGetMidY(area)-height/2'));
  assert.ok(center.includes('CGRectGetHeight(area)*0.85'));
  assert.ok(center.includes('list.preferredContentSize.height'));
  assert.ok(center.includes('nav.topViewController'));
  assert.ok(center.includes('UIKeyboardWillChangeFrameNotification'));
  assert.ok(center.includes('cornerRadius=22'));
  assert.ok(center.includes('shouldRemovePresentersView {return NO;}'));
  const animator=part('@implementation TDCenteredAnimator','@interface TDCenteredTransition');
  assert.ok(animator.includes('view.alpha=showing?1:0')&&!animator.includes('translation'));
});

test('Cyber Neon is native browser chrome and a local blank-tab start page, not a website stylesheet',()=>{
  const home=part('- (void)refreshCyberHome {','// Native error surface:');
  assert.ok(native.includes('static UIColor *TDCyberInk(void)'));
  assert.ok(native.includes('TDCyberOutline(addressSurface,8)'));
  assert.ok(home.includes('tab&&!tab.URL&&!tab.loading'));
  assert.ok(home.includes('![self.pendingGetURLs objectForKey:tab]'));
  assert.ok(home.includes('![self.deferredURLs objectForKey:tab]'));
  assert.ok(home.includes('![self.pageFailures objectForKey:tab]'));
  assert.ok(home.includes('self.historyEnabled?[self addressMatches:@""]:@[]'));
  assert.ok(home.includes('[weakSelf navigateAddress:url]'));
  assert.ok(!home.includes('loadHTMLString')&&!home.includes('evaluateJavaScript'));
  assert.ok(native.includes('[self.cyberHome removeFromSuperview];self.cyberHome=nil;\n    self.web=tab;'));
  assert.ok(native.includes('if(web==self.web){[self.cyberHome removeFromSuperview];self.cyberHome=nil;}'));
  assert.ok(native.includes('[self createTab:self.homepageURL]'));
  assert.ok(native.includes('modal.overrideUserInterfaceStyle=UIUserInterfaceStyleDark'));
});

test('URL clear button clears the draft only and keeps local recent suggestions',()=>{
  const clear=part('- (BOOL)textFieldShouldClear:(UITextField *)field {','- (void)textFieldDidEndEditing:');
  assert.ok(native.includes('self.address.clearButtonMode=UITextFieldViewModeWhileEditing'));
  assert.ok(!native.includes('self.address.clearButtonMode=UITextFieldViewModeNever'));
  assert.ok(native.includes('self.address.tintColor=TDCyberInk()'));
  assert.ok(native.includes('@[self.address,reloadButton]'));
  assert.ok(clear.includes('field.text=@""'));
  assert.ok(clear.includes('self.addressShowingRecent=YES'));
  assert.ok(clear.includes('[self updateAddressSuggestions]'));
  assert.ok(!/loadRequest|navigateAddress|resignFirstResponder|removeAllObjects|closeBrowser/.test(clear));
});

test('URL editing expands the same field across the toolbar and restores controls on dismissal',()=>{
  const layout=part('- (void)setAddressExpanded:(BOOL)expanded {','- (void)cancelAddressEditing {');
  const cancel=part('- (void)cancelAddressEditing {','- (BOOL)textFieldShouldClear:');
  const end=part('- (void)textFieldDidEndEditing:(UITextField *)field {','- (void)textFieldDidBeginEditing:');
  const begin=part('- (void)textFieldDidBeginEditing:(UITextField *)field {','- (BOOL)textFieldShouldReturn:');
  for(const name of ['homeButton','toolsButton','recipeButton','reloadButton'])assert.ok(layout.includes('self.'+name+'.hidden=expanded'));
  assert.ok(layout.includes('self.cancelAddressButton.hidden=!expanded'));
  assert.ok(native.includes('cancelAddress.hidden=YES;self.cancelAddressButton=cancelAddress'));
  assert.ok(native.includes('@[self.homeButton,addressSurface,self.toolsButton,self.recipeButton,cancelAddress]'));
  assert.ok(begin.includes('[self setAddressExpanded:YES]'));
  assert.ok(end.includes('[self setAddressExpanded:NO]'));
  assert.ok(end.includes('tab.URL.absoluteString?:self.addressBeforeEditing'));
  assert.ok(cancel.includes('[self.address resignFirstResponder]'));
  assert.ok(!/loadRequest|navigateAddress|closeBrowser/.test(cancel+layout));
  assert.ok(native.includes('width.priority=999'));
});

test('extension archive import has distinct file and folder actions, with clear unsupported-runtime reporting',()=>{
  const choice=part('- (void)showPackageImportChoices:(NSString *)kind {','- (void)showImportedFiles:');
  assert.ok(choice.includes('script?2:3'));
  assert.ok(choice.includes('[o pickImport:kind folder:YES]'));
  assert.ok(choice.includes('[o pickImport:kind]'));
  const picker=part('- (void)pickImport:(NSString *)kind folder:(BOOL)folder {','- (void)cancelFileImport {');
  assert.ok(picker.includes('asCopy:!folder'));
  assert.ok(picker.includes('UTTypeZIP')&&picker.includes('UTTypeFolder'));
  assert.ok(native.includes('m[@"background"]||[permissions containsObject:@"userScripts"]'));
  assert.ok(native.includes('Import a .user.js file directly instead.'));
});

test('compatibility report and runtime share grant allowlist and manual mode survives toggles',()=>{
  const support=part('static NSSet<NSString *> *TDSupportedScriptGrants(void) {','// Persist only tab URLs');
  const report=part('- (void)showScriptCompatibility:(NSDictionary *)record {','- (void)refreshRunningScriptPanel:');
  const automatic=part('- (BOOL)scriptSupportsAutomaticRun:(NSDictionary *)record {','- (void)queueAutomaticScriptsForWeb:');
  const setting=part('- (void)setScriptAutomatic:(BOOL)automatic record:(NSDictionary *)record {','- (void)showScriptCompatibility:');
  assert.ok(support.includes('GM_addValueChangeListener')&&support.includes('GM.removeValueChangeListener'));
  assert.ok(report.includes('TDSupportedScriptGrants()')&&report.includes('TDUnsupportedScriptGrants(meta)'));
  assert.ok(native.includes('NSSet *supported=TDSupportedScriptGrants()'));
  assert.ok(automatic.includes('TDUnsupportedScriptGrants(meta).count||TDHasNetworkGrant(meta)'));
  assert.ok(setting.includes('updated[@"manualOnly"]=@(!automatic)'));
  assert.ok(setting.includes('[self saveLibrary]')&&setting.includes('[self.autoScriptQueue removeObject:record[@"id"]]'));
  assert.ok(native.includes('GM_addValueChangeListener,GM_removeValueChangeListener}=__td.legacy'));
});

test('metadata rules narrow approved origin at queue, manual confirmation and execution',()=>{
  const rules=part('static BOOL TDRecordAllowsURL(NSDictionary *record, NSURL *url) {','static BOOL TDRunRuleSelfTest(void) {');
  const auto=part('- (BOOL)scriptSupportsAutomaticRun:(NSDictionary *)record {','- (void)queueAutomaticScriptsForWeb:');
  const queue=part('- (void)queueAutomaticScriptsForWeb:(WKWebView *)web {','- (void)confirmScript {');
  const run=part('- (void)executeScriptRecord:(NSDictionary *)record web:(WKWebView *)tab epoch:(NSUInteger)epoch automatic:(BOOL)automatic {','- (void)importExtensionData:');
  assert.ok(rules.includes('![record[@"origin"] isEqual:TDOrigin(url)]'));
  assert.ok(rules.includes('if(!TDMetadataRulesValid(meta))return NO'));
  assert.ok(rules.includes('if(!allowed)return NO'));
  assert.ok(rules.includes('meta[@"exclude-match"]')&&rules.includes('meta[@"exclude"]'));
  assert.ok(auto.includes('TDMetadataRulesValid(meta)')&&auto.includes('TDHasNetworkGrant(meta)'));
  assert.ok(queue.includes('TDRecordAllowsURL(record,web.URL)')&&queue.includes('TDRecordAllowsURL(record,self.web.URL)'));
  assert.ok(native.includes('if(!TDRecordAllowsURL(record,self.web.URL))'));
  assert.ok(run.includes('if(!TDRecordAllowsURL(record,tab.URL))return'));
  assert.ok(native.includes('result[@"metadataOverflow"]=@YES'));
  assert.ok(native.includes('BOOL rulePass=TDRunRuleSelfTest()'));
});
test('version checks require user consent and only compare metadata without installing code',()=>{
  const start=part('- (void)checkScriptVersion:(NSDictionary *)record {','- (void)downloadScriptVersion:');
  const download=part('- (void)downloadScriptVersion:(NSDictionary *)record url:(NSURL *)url tab:(WKWebView *)tab epoch:(NSUInteger)epoch {','- (void)showScriptCompatibility:');
  assert.ok(start.includes('UIAlertControllerStyleAlert')&&start.includes('No new code is installed or executed'));
  assert.ok(download.includes('self.documentEpoch!=epoch')&&download.includes('owner.documentEpoch!=epoch'));
  assert.ok(download.includes('download start:url limit:262144'));
  assert.ok(download.includes('local[@"name"] isEqual:remote[@"name"]')&&download.includes('local[@"namespace"]'));
  assert.ok(download.includes('TDVersionOrder(old,next)'));
  assert.ok(!/saveLibrary|saveImportedScript|executeScriptRecord|evaluateJavaScript/.test(download));
  assert.ok(native.includes('TDVersionCheckURL(metadata)'));
});
