import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

test('disclosure collapse returns to bottom and preserves history reading position',{
 skip:!process.env.PLAYWRIGHT_MODULE&&'Set PLAYWRIGHT_MODULE for the browser regression',timeout:60000
},async()=>{
const playwright=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const {chromium}=playwright.default||playwright;
const browser=await chromium.launch({...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'msedge'}),headless:true});
try{
 for(const [width,scroll] of [[1200,'desktop'],[390,'document'],[390,'internal']])for(const reducedMotion of ['no-preference','reduce']){
  const page=await browser.newPage({viewport:{width,height:720},reducedMotion,isMobile:width===390,hasTouch:width===390});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.hostname!=='disclosure.test')return route.abort();
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}html,body,.messages,.work-list{overflow-anchor:none}body{margin:0}.chat-body{display:flex;flex-direction:column;height:100dvh}.mobile-document-scroll .chat-body{height:auto}
    .messages{overflow:auto;min-height:0;flex:1}.composer-wrap{height:90px;flex-shrink:0}.mobile-topbar{height:30px}.history{height:1200px}.work-list{max-height:250px;overflow:auto}.tail{height:100px}
    </style><body class="codex-app"><main class="app-main"><header class="mobile-topbar"></header><section class="chat-body"><div id="messages" class="messages"></div><div class="composer-wrap"><textarea id="input"></textarea></div></section></main>`});
   const allowed=['bottom-follow.js','disclosure-motion.js','message-ui.js','mobile-document-scroll.js','mobile-document-scroll.css','scroll-policy.js','turn-work.js'];
   const name=url.pathname.split('/').at(-1);
   if(!allowed.includes(name))return route.abort();
   return route.fulfill({contentType:name.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(new URL(`../public/codex/${name}`,import.meta.url))});
  });
  await page.goto(`http://disclosure.test/?mobileScroll=${scroll==='internal'?'internal':'document'}`);
  await page.evaluate(async()=>{
   const {mountMobileDocumentScroll}=await import('/codex/mobile-document-scroll.js');mountMobileDocumentScroll();
   const {bottomFollow}=await import('/codex/bottom-follow.js');window.follow=bottomFollow(messages);
   const {animateDisclosure}=await import('/codex/message-ui.js');window.animateDisclosure=animateDisclosure;
   const {foldTurnWork}=await import('/codex/turn-work.js');window.foldTurnWork=foldTurnWork;
   window.bottomGap=()=>Math.max(0,messages.scrollHeight-messages.clientHeight-messages.scrollTop);
  });
  if(scroll==='document')await page.waitForFunction(()=>document.documentElement.classList.contains('mobile-document-scroll'));
  const simulate=async(kind)=>{
   return await page.evaluate(async kind=>{
    const frame=()=>new Promise(requestAnimationFrame);
    messages.innerHTML='<div class="history"></div><div class="tail"></div>';
    let panel,list;
    if(kind==='turn'){
     const heading=document.createElement('div'),work=document.createElement('div');
     Object.assign(heading.dataset,{item:'processing:turn',turnId:'turn',duration:'3000'});
     heading.innerHTML='<span>Work</span><span class="reply-processing-line"></span>';
     Object.assign(work.dataset,{item:'work',turnId:'turn',work:'true'});work.style.height='340px';
     [panel]=foldTurnWork([heading,work],new Map(),new Set());messages.lastChild.before(panel);
    }else{
     const host=document.createElement('div');host.className='work-list';host.innerHTML='<details><summary>Work</summary><div style="height:340px">Output</div></details><div style="height:360px">Other records</div>';
     list=kind==='nested'||kind==='local'?host:null;
     if(list){messages.lastChild.before(list);panel=list.firstChild;}
     else{panel=host.firstChild;messages.lastChild.before(panel);}
     animateDisclosure(panel,panel.lastChild);
    }
    const summary=panel.firstChild;
    const waitMotion=async()=>{await Promise.all(panel.getAnimations({subtree:true}).map(animation=>animation.finished));await frame();await frame();};
    messages.scrollTop=messages.scrollHeight;follow.commit(true);await frame();await frame();
    summary.click();await waitMotion();
    const opened=panel.open;
    messages.scrollTop=messages.scrollHeight;
    if(kind==='turn')messages.scrollTop-=60;
    if(kind==='history')messages.scrollTop=500;
    if(list)list.scrollTop=kind==='local'?355:0;
    await frame();await frame();
    const before={gap:bottomGap(),top:messages.scrollTop,list:list?.scrollTop,head:summary.getBoundingClientRect().top};
    const gaps=[];summary.click();
    for(let index=0;panel.open&&index<60;index++){await frame();gaps.push(bottomGap());}
    await waitMotion();
    const after={gap:bottomGap(),top:messages.scrollTop,list:list?.scrollTop,head:summary.getBoundingClientRect().top,open:panel.open};
    if(kind!=='history'){
     messages.lastChild.style.height='290px';await frame();await frame();await frame();
    }
    return {opened,before,after,maxGap:Math.max(...gaps,0),afterGrowth:bottomGap()};
   },kind);
  };
  for(const kind of ['nested','local','turn','history']){
   const result=await simulate(kind),label=`${scroll} ${reducedMotion} ${kind}`;
   assert.equal(result.opened,true,label);assert.equal(result.after.open,false,label);
   if(kind==='history'){
    assert.ok(result.before.gap>100,label);assert.ok(Math.abs(result.before.top-result.after.top)<2,label);assert.ok(Math.abs(result.before.head-result.after.head)<2,label);
   }else{
    assert.ok(result.after.gap<2,`${label} final gap: ${result.after.gap}`);
    assert.ok(result.maxGap<=result.before.gap+2,`${label} overshoot: ${result.maxGap}`);
    assert.ok(result.afterGrowth<2,`${label} gap after content growth: ${result.afterGrowth}`);
    if(kind==='turn')assert.ok(Math.abs(result.before.gap-60)<2,label);
    if(kind==='local')assert.ok(result.before.list-result.after.list>300,label);
   }
  }
  assert.deepEqual(errors,[]);await page.close();
 }
}finally{await browser.close();}
});
