import assert from "node:assert/strict";
import {test} from "node:test";
import {createBrowserRuntime} from "../../src-tauri/src/browser_gm_runtime.mjs";
const grants=["GM_getValue","GM_setValue","GM_deleteValue","GM_listValues","GM_log","GM_info","GM.getValue","GM.setValue"];
test("legacy and async GM use typed, isolated snapshot",async()=>{
  const r=createBrowserRuntime({a:1},{name:"Test"},grants,null);
  r.legacy.GM_setValue("obj",{arr:[true,2]});
  await r.GM.setValue("b",3);
  const copy=r.legacy.GM_getValue("obj");copy.arr.push(9);
  assert.deepEqual(await r.GM.getValue("obj"),{arr:[true,2]});
  assert.equal(r.legacy.GM_getValue("missing",7),7);
  assert.equal(r.legacy.GM_info.script.name,"Test");
  r.legacy.GM_deleteValue("a");r.legacy.GM_log("done");
  assert.deepEqual(JSON.parse(r.finish()),{values:{obj:{arr:[true,2]},b:3},logs:["done"]});
  assert.throws(()=>r.legacy.GM_setValue("late",1),/Execution ended/);
});
test("no privileged APIs and no ungranted methods",()=>{
  const r=createBrowserRuntime({}, {}, ["GM_getValue"], null);
  assert.equal(r.legacy.GM_setValue,undefined);
  assert.equal(r.GM.getValue,undefined);
  assert.equal(r.chrome,undefined);
  assert.equal(r.legacy.GM_xmlhttpRequest,undefined);
});
test("quota and key validation",()=>{
  const r=createBrowserRuntime({}, {}, grants,null);
  assert.throws(()=>r.legacy.GM_setValue("__proto__",1));
  assert.throws(()=>r.legacy.GM_setValue("large","x".repeat(33000)),/quota/);
  assert.deepEqual(JSON.parse(r.finish()).values,{});
});
test("manual extension storage and manifest only",async()=>{
  const r=createBrowserRuntime({}, {}, [], {name:"Demo",version:"1",manifest_version:3});
  await r.chrome.storage.local.set({a:4});
  assert.equal((await r.chrome.storage.local.get({a:0,b:5})).b,5);
  assert.equal(r.chrome.runtime.getManifest().name,"Demo");
  assert.equal(r.chrome.tabs,undefined);
  assert.equal(r.chrome.runtime.sendMessage,undefined);
  await assert.rejects(r.chrome.storage.local.set({b:2,big:"z".repeat(33000)}));
  assert.deepEqual(JSON.parse(r.finish()).values,{a:4});
});
