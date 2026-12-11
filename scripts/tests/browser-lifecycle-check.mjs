import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL('../../src-tauri/src/'+path, import.meta.url), 'utf8');
const native = read('private_browser.m');
const sync = read('browser_tab_sync.m');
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
  assert.ok(part('- (void)webViewWebContentProcessDidTerminate:').includes('[self pauseTabSync];self.documentEpoch++;self.autoScriptQueue=nil;'));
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
