import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {activityRows} from '../public/codex/activity-view.js';

test('activity filters intersect title and project aliases without changing the full history',()=>{
  const rows=[{key:'a',name:'UI',cwd:'D:/project',needsAttention:true,running:true},{key:'b',running:true}];
  const feedback=new Set(['a','missing']),names={'d:/PROJECT':'前端'};
  assert.deepEqual(activityRows(rows,feedback,names,'前端 ui','reply'),{
    matches:[rows[0]],counts:{running:1,attention:1,reply:1}
  });
  assert.deepEqual(activityRows(rows,feedback,names,'','running').matches,rows);
  assert.equal(activityRows(rows,feedback,names,'missing').matches.length,0);
  assert.equal(rows.length,2);
});

test('new chat keeps the draft and plan controls, and activity searches preserve projects',{
  skip:!process.env.PLAYWRIGHT_MODULE&&'Set PLAYWRIGHT_MODULE',timeout:90000
},async()=>{
  const playwright=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'activity-')),data=path.join(root,'data'),cwd=path.join(root,'Studio');
  fs.mkdirSync(path.join(data,'codex/default'),{recursive:true});fs.mkdirSync(cwd);
  process.env.CODEX_WEB_DATA_DIR=data;process.env.CODEX_WEB_WORKSPACE=cwd;
  fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({codexBinary:process.execPath,
    codexArguments:[fileURLToPath(new URL('./fixture-engine.mjs',import.meta.url))],
    profiles:[{id:'default',cwd,provider:'chatgpt'}]}));
  let running,browser;
  try{
    const {startStandalone}=await import('../src/standalone.js');
    running=await startStandalone({port:0});
    const manager=running.service.context.codex;
    const instances=await Promise.all(Array.from({length:5},()=>manager.start('default')));
    assert(instances[0]?.ready&&instances.every(instance=>instance===instances[0]));
    const {thread}=await manager.rpc('default','thread/start',{cwd});
    browser=await (playwright.default||playwright).chromium.launch({...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'msedge'}),headless:true});
    for(const [width,height,scheme] of [[1366,850,'light'],[390,844,'dark'],[320,640,'light']]){
      const page=await browser.newPage({viewport:{width,height},colorScheme:scheme,isMobile:width<760,hasTouch:width<760}),errors=[];
      page.setDefaultTimeout(7000);
      page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
      const gate=Promise.withResolvers();
      await page.route('**/codex-api/v1/history',async route=>{
        await gate.promise;
        const history=await (await route.fetch()).json();
        const row=history.find(row=>row.threadId===thread.id);
        await route.fulfill({json:[{...row,name:'优化聊天界面',needsAttention:true},
          {...row,threadId:'other',key:'other',name:'验证移动端布局',running:true},
          {...row,threadId:'third',key:'third',name:'整理项目文档'}]});
      });
      if(width!==320)await page.route('**/codex-api/v1/capabilities',async route=>{
        const value=await (await route.fetch()).json();
        value.browserState.attachmentUpload={endpoint:'/fixture/uploads',directory:cwd};
        await route.fulfill({json:value});
      });
      await page.goto(new URL('?fresh=1',running.url).href);
      await page.waitForSelector('body:not([data-booting]) .start-view');
      assert.equal(await page.isEnabled('#send'),true);
      await page.fill('#input','保留草稿');
      gate.resolve();
      await page.waitForSelector('.start-list .activity-open');
      assert.equal(await page.inputValue('#input'),'保留草稿');
      await page.emulateMedia({reducedMotion:width===320?'reduce':'no-preference'});
      const snapshot=async name=>{
        if(process.env.ACTIVITY_SCREENSHOTS)await page.screenshot({animations:'disabled',path:path.join(process.env.ACTIVITY_SCREENSHOTS,name+'-'+width+'.png')});
      };
      await snapshot('start');
      await page.click('#composer-add');
      const menu=page.locator('.composer-add-menu:not([inert])');
      for(const label of ['上传文件','选择图片或视频','拍照','录像']){
        assert.equal(await menu.getByText(label,{exact:true}).count(),0);
      }
      await menu.getByText('文件和文件夹',{exact:true}).click();
      if(width===320){
        await menu.getByText('添加图片',{exact:true}).waitFor();
        await page.keyboard.press('Escape');
        await page.click('#composer-add');
      }else{
        const [dialog]=await Promise.all([page.waitForEvent('filechooser'),menu.getByText('录像',{exact:true}).click()]);
        assert.equal(await dialog.element().getAttribute('accept'),'video/*');
        assert.equal(await dialog.element().getAttribute('capture'),'environment');
        await dialog.setFiles([]);
      }
      assert.equal(await page.locator('.start-list .activity-open').count(),3);
      assert.equal(await page.isVisible('#interrupt'),false);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.start-view').scrollWidth<=document.querySelector('#messages').clientWidth));
      await page.click('.start-actions button:nth-child(2)');
      assert.match(await page.inputValue('#input'),/^保留草稿\n\n请梳理/);
      await page.click('.start-plan');await page.waitForSelector('.start-plan[aria-pressed=true]');
      await page.click('.start-plan');await page.waitForSelector('.start-plan[aria-pressed=false]');
      await page.click('.start-continue button');
      await page.click('#collapse-projects');
      await page.click('[data-filter=reply]');
      assert.equal(await page.locator('.activity-list button').count(),0);
      running.service.context.emit('codex',{profile:'default',method:'item/completed',
        params:{threadId:'third',item:{type:'agentMessage',id:'answer',text:'Done'}}});
      await page.waitForSelector('.activity-list .new-reply');
      assert.equal(await page.locator('.activity-list strong').innerText(),'整理项目文档');
      await page.click('[data-filter=running]');
      assert.equal(await page.locator('.activity-list strong').innerText(),'验证移动端布局');
      await page.fill('#search','不存在');
      assert.equal(await page.locator('.activity-list button').count(),0);
      await page.press('#search','Escape');
      assert.equal(await page.locator('#threads details[open]').count(),0);
      await page.click('[data-filter=attention]');
      await page.fill('#search','studio 聊天');
      await snapshot('filtered');
      await page.press('#search','ArrowDown');
      await page.keyboard.press('Enter');
      await page.waitForSelector('[data-item="empty-chat"]');
      assert.equal(await page.locator('#welcome').count(),0);
      assert.equal(await page.isVisible('#interrupt'),true);
      await page.keyboard.press('Control+k');
      await page.waitForSelector('.start-view');
      assert.equal(await page.locator('.start-view').count(),1);
      if(width===1366){
        await page.click('#account');
        await page.click('[data-settings="runtime"]');
        const stats=await page.locator('[data-panel="runtime"]').innerText();
        assert.match(stats,/会话列表\s*\d+ \/ \d+ ms/);
        assert.match(stats,/网页会话恢复/);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser?.close();await running?.close();fs.rmSync(root,{recursive:true,force:true});}
});
