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

test("bulk GM storage is grant-gated and atomic", async()=>{
  const r=createBrowserRuntime({a:1},{},["GM_getValues","GM_setValues","GM_deleteValues","GM.getValues","GM.setValues","GM.deleteValues"],null);
  r.legacy.GM_setValues({b:2,c:{ok:true}});
  assert.deepEqual({...r.legacy.GM_getValues(["a","b","missing"])},{a:1,b:2});
  assert.deepEqual({...await r.GM.getValues({a:0,missing:7})},{a:1,missing:7});
  await assert.rejects(r.GM.setValues({d:4,big:"x".repeat(33000)}),/quota/);
  assert.equal(r.legacy.GM_getValues(["d"]).d,undefined);
  await r.GM.deleteValues(["a","b"]);
  assert.deepEqual(JSON.parse(r.finish()).values,{c:{ok:true}});
  assert.throws(()=>r.legacy.GM_setValues({}),/Execution ended/);
});
test("GM_addStyle appends a style element and respects grants",async()=>{
  const old=globalThis.document;
  const nodes=[];
  globalThis.document={createElement:tag=>({tag}),head:{appendChild:node=>nodes.push(node)}};
  try{
    const r=createBrowserRuntime({}, {}, ["GM_addStyle","GM.addStyle"],null);
    const style=r.legacy.GM_addStyle("body { color: red; }");
    assert.equal(style.tag,"style");
    assert.equal(nodes[0].textContent,"body { color: red; }");
    await r.GM.addStyle("p { font-weight: bold; }");
    assert.equal(nodes.length,2);
    assert.throws(()=>r.legacy.GM_addStyle("x".repeat(65537)),/limit/);
    assert.equal(createBrowserRuntime({}, {}, [], null).legacy.GM_addStyle,undefined);
  }finally{if(old===undefined)delete globalThis.document;else globalThis.document=old;}
});

test("cooperative checkpoint blocks until resumed and rejects after finish", async()=>{
  const r=createBrowserRuntime({}, {}, [], null);
  assert.equal(r.control.setPaused(true),true);
  let advanced=false;
  const p=r.TD.checkpoint().then(()=>{advanced=true;});
  await Promise.resolve();
  assert.equal(advanced,false);
  assert.equal(r.control.setPaused(false),true);
  await p;assert.equal(advanced,true);
  r.finish();
  await assert.rejects(r.TD.checkpoint(),/Execution ended/);
  assert.equal(r.control.setPaused(true),false);
});
test("extension local keys and byte counts are bounded to stored entries",async()=>{
  const r=createBrowserRuntime({a:4,b:"hello"}, {}, [], {name:"Demo"});
  assert.deepEqual(await r.chrome.storage.local.getKeys(),["a","b"]);
  assert.equal(await r.chrome.storage.local.getBytesInUse("a"),2);
  assert.equal(await r.chrome.storage.local.getBytesInUse(["missing"]),0);
  assert.equal(await r.chrome.storage.local.getBytesInUse(null),10);
  assert.equal(await new Promise(resolve=>r.chrome.storage.local.getKeys(resolve)).then(x=>x.length),2);
  assert.equal(r.chrome.tabs,undefined);
});

test("pause status distinguishes pending, paused, resumed and ended",async()=>{
  const r=createBrowserRuntime({}, {}, [], null);
  assert.equal(r.control.state(),"running");
  r.control.setPaused(true);assert.equal(r.control.state(),"pending");
  const p=r.TD.checkpoint();assert.equal(r.control.state(),"paused");
  r.control.setPaused(false);assert.equal(r.control.state(),"running");
  await p;r.finish();assert.equal(r.control.state(),"ended");
});

test("GM request subset is grant gated, drains callbacks and respects CORS/host scope",async()=>{
  const oldFetch=globalThis.fetch, oldLocation=globalThis.location;
  const calls=[];
  globalThis.location={href:"https://example.com/page"};
  globalThis.fetch=async(url,options)=>{
    calls.push({url,options});
    return new Response('{"ok":true}',{status:200,headers:{"content-type":"application/json"}});
  };
  try{
    const r=createBrowserRuntime({}, {connect:["api.example.org","*"]},
      ["GM_xmlhttpRequest","GM.xmlHttpRequest","GM_setValue"],null);
    r.legacy.GM_xmlhttpRequest({url:"/local",onload:response=>r.legacy.GM_setValue("status",response.status)});
    const result=await r.GM.xmlHttpRequest({url:"https://api.example.org/data",responseType:"json"});
    assert.deepEqual(result.response,{ok:true});
    assert.equal(calls[1].options.mode,"cors");
    assert.equal(calls[1].options.credentials,"omit");
    assert.equal(calls[1].options.redirect,"error");
    for(const url of ["https://other.example.net/","http://example.com/","https://user:pass@api.example.org/"])
      await assert.rejects(r.GM.xmlHttpRequest({url}));
    assert.equal(calls.length,2);
    await r.drain();
    assert.equal(JSON.parse(r.finish()).values.status,200);
    assert.equal(createBrowserRuntime({}, {}, [],null).GM.xmlHttpRequest,undefined);
  }finally{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});
test("legacy GM request exposes error and abort without granting wildcard hosts",async()=>{
  const oldLocation=globalThis.location;
  globalThis.location={href:"https://example.com/"};
  try{
    const r=createBrowserRuntime({}, {connect:["*"]}, ["GM_xmlhttpRequest"],null);
    let error;
    const handle=r.legacy.GM_xmlhttpRequest({url:"https://example.net/",onerror:v=>error=v});
    assert.equal(typeof handle.abort,"function");
    await r.drain();assert.equal(error.status,0);assert.match(error.statusText,/@connect/);r.finish();
  }finally{if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});

test("GM value listeners are local, grant-gated, isolated and atomic",async()=>{
  const r=createBrowserRuntime({x:1},{},["GM_addValueChangeListener","GM_removeValueChangeListener","GM_setValue","GM_setValues","GM_deleteValue","GM.addValueChangeListener","GM.removeValueChangeListener"],null);
  const events=[];
  const id=r.legacy.GM_addValueChangeListener("x",(...args)=>events.push(args));
  r.legacy.GM_setValue("x",2);r.legacy.GM_setValue("x",2);
  assert.deepEqual(events,[["x",1,2,false]]);
  assert.throws(()=>r.legacy.GM_setValues({x:3,big:"z".repeat(33000)}),/quota/);
  assert.equal(events.length,1);
  r.legacy.GM_setValues({x:4,y:5});
  assert.deepEqual(events[1],["x",2,4,false]);
  r.legacy.GM_removeValueChangeListener(id);
  r.legacy.GM_deleteValue("x");assert.equal(events.length,2);
  const asyncId=await r.GM.addValueChangeListener("y",()=>{});
  await r.GM.removeValueChangeListener(asyncId);
  assert.equal(createBrowserRuntime({}, {}, [],null).legacy.GM_addValueChangeListener,undefined);
  r.finish();
  assert.throws(()=>r.legacy.GM_addValueChangeListener("x",()=>{}),/Execution ended/);
});
