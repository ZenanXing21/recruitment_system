import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createAssistantDock} from '../public/assistant-dock.js';
import {createAssistant} from '../public/phase5-ui.js';

function harness(){
 const node=()=>({hidden:true,innerHTML:'',events:{},attrs:{},classes:new Set(),addEventListener(type,fn){this.events[type]=fn;},setAttribute(k,v){this.attrs[k]=v;},get classList(){return {toggle:(k,v)=>v?this.classes.add(k):this.classes.delete(k)};},focus(){this.focused=true;}});
 const rail=node(),settings=node(),host=node(),toggle=node(),body=node(),thread={scrollTop:0,scrollHeight:80};
 Object.defineProperty(host,'childElementCount',{get(){return this.innerHTML?1:0}});
 host.querySelector=rail.querySelector=()=>thread;
 const doc={body,events:{},querySelector(s){return ({'#assistant-rail':rail,'#assistant-rail-model':settings,'#assistant-host':host,'#assistant-launcher':toggle})[s]||null;},querySelectorAll(){return [toggle]},addEventListener(type,fn){(this.events[type]??=[]).push(fn);}};
 const hit=(selector,value={})=>({target:{closest:s=>s===selector?value:null},button:0,preventDefault(){this.prevented=true;}});
 return {doc,rail,settings,host,toggle,thread,body,hit};
}
test('dock toggle, settings and response links work without route navigation on open/close',()=>{
 const h=harness(),mounted=[],routes=[];
 const dock=createAssistantDock({doc:h.doc,assistant:{mount:m=>mounted.push(m)},modelPanel:m=>m.model,navigate:p=>routes.push(p)});
 dock.sync();assert.equal(h.rail.hidden,true);assert.equal(h.toggle.hidden,false);assert.equal(h.toggle.attrs['aria-expanded'],'false');assert.ok(!h.body.classes.has('assistant-open'));
 dock.updateModel({model:'mock'});assert.equal(h.rail.hidden,true);
 h.toggle.events.click();assert.equal(h.rail.hidden,false);assert.equal(h.toggle.hidden,true);assert.equal(h.toggle.attrs['aria-expanded'],'true');assert.ok(h.body.classes.has('assistant-open'));
 const settingsToggle={setAttribute(k,v){this[k]=v;}};
 h.rail.events.click(h.hit('[data-assistant-settings]',settingsToggle));assert.equal(h.settings.hidden,false);assert.equal(settingsToggle['aria-expanded'],'true');assert.equal(h.settings.innerHTML,'mock');
 const link=h.hit('a[data-nav]',{getAttribute:()=>'/jobs?id=2'});h.rail.events.click(link);assert.ok(link.prevented);assert.deepEqual(routes,['/jobs?id=2']);assert.ok(dock.isOpen());
 h.rail.events.click(h.hit('[data-assistant-close]'));assert.equal(h.rail.hidden,true);assert.equal(h.toggle.hidden,false);assert.ok(!h.body.classes.has('assistant-open'));assert.ok(h.toggle.focused);assert.deepEqual(routes,['/jobs?id=2']);
 h.toggle.events.click();assert.equal(h.settings.hidden,false);
 h.doc.events.keydown[0]({key:'Escape'});assert.equal(h.rail.hidden,true);assert.equal(h.toggle.hidden,false);dock.sync();assert.equal(h.rail.hidden,true);
});
test('real assistant retains nine shortcuts, draft and pending answer while dock is closed and pages refresh',async()=>{
 const h=harness(),originalDocument=globalThis.document,originalFetch=globalThis.fetch;
 globalThis.document=h.doc;
 let release;
 globalThis.fetch=()=>new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>({text:'test response'})});});
 try{
  const assistant=createAssistant({refresh:async()=>{}}),model={configured:true,baseURL:'https://example.invalid',model:'mock'};
  const dock=createAssistantDock({doc:h.doc,assistant,modelPanel:()=>'<section>settings</section>',navigate:()=>{}});
  dock.updateModel(model);dock.setOpen(true);assert.equal((h.host.innerHTML.match(/data-assistant-quick=/g)||[]).length,9);
  const shortcut=h.hit('[data-assistant-quick]',{dataset:{assistantQuick:'progress'}});
  const pending=h.doc.events.click[0](shortcut);assert.match(h.host.innerHTML,/disabled/);
  dock.setOpen(false);dock.sync();dock.updateModel({...model});release();await pending;
  dock.setOpen(true);assert.match(h.host.innerHTML,/test response/);
  h.doc.events.input[0]({target:{id:'assistant-message',value:'draft preserved'}});
  dock.setOpen(false);dock.updateModel({...model});dock.setOpen(true);
  // Unchanged model deliberately avoids replacing the real textarea; changing model rerenders and must reproduce draft.
  dock.updateModel({...model,available:true});assert.match(h.host.innerHTML,/draft preserved/);assert.match(h.host.innerHTML,/test response/);
 }finally{globalThis.document=originalDocument;globalThis.fetch=originalFetch;}
});
test('assistant is outside route shell and static assets are registered',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8'),server=readFileSync(new URL('../src/server.js',import.meta.url),'utf8');
 assert.match(html,/<div id="app">.*?<\/div><\/div>\s*<button id="assistant-launcher".*?<aside id="assistant-rail"[^>]*hidden>/s);
 assert.equal((html.match(/id="assistant-launcher"/g)||[]).length,1);
 assert.doesNotMatch(app,/data-assistant-toggle|dock\.setOpen\(true\)|name:'AI招聘助手'/);
 assert.equal((html.match(/id="assistant-host"/g)||[]).length,1);
 assert.doesNotMatch(app,/id="assistant-host"/);
 assert.match(app,/dock\.updateModel\(state\.model\)/);
 assert.match(server,/\['\/assistant-dock\.js','text\/javascript/);
});
