import { expect } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchApp, closeApp } from './desktop-harness.mjs';
export async function runScheduledDesktop() {
 const dataDir=await mkdtemp(join(tmpdir(),'companion-scheduled-'));
 let app;
 try {
  app=await launchApp({chromiumSandbox:true,args:[resolve('.'),'--fixture',`--data-dir=${dataDir}`],cwd:resolve('.')},dataDir);
  const remote=app.windows().find(p=>p.url().includes('fixture.html'))??await app.waitForEvent('window', {predicate:p=>p.url().includes('fixture.html')});
  const local=app.windows().find(p=>p.url().includes('/ui/'))??await app.waitForEvent('window',{predicate:p=>p.url().includes('/ui/')});
  await remote.waitForSelector('#companion-overlay');
  await expect.poll(async()=> (await local.evaluate(()=>window.companion.status())).chat.ready).toBe(true);
  const composer=remote.locator('#main footer [role=textbox]'),send=remote.locator('footer button.send');
  await composer.fill('Ordinary Send before scheduling');await send.click();
  await expect.poll(()=>remote.evaluate(()=>window.fixtureSent)).toEqual(['Ordinary Send before scheduling']);
  expect(await remote.evaluate(()=>window.fixtureScheduledSent.length)).toBe(0);
  await composer.fill('Ordinary Send after cancelled long press');
  const bounds=await send.boundingBox(),cdp=await remote.context().newCDPSession(remote);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2,id:1}]});
  await expect.poll(()=>remote.evaluate(()=>document.activeElement?.id)).toBe('companion-navigation');
  await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});await cdp.detach();
  expect(await remote.evaluate(()=>window.fixtureSent.length)).toBe(1);expect(await remote.evaluate(()=>window.fixtureScheduledSent.length)).toBe(0);
  await send.click();await expect.poll(()=>remote.evaluate(()=>window.fixtureSent)).toEqual(['Ordinary Send before scheduling','Ordinary Send after cancelled long press']);
  await composer.fill('Disposable scheduled desktop text');
  await send.click({button:'right'});
  await expect.poll(()=>remote.evaluate(()=>document.activeElement?.id)).toBe('companion-navigation');
  expect(await remote.evaluate(()=>window.fixtureSent.length)).toBe(2);expect(await remote.evaluate(()=>window.fixtureScheduledSent.length)).toBe(0);
  // The actual closed-shadow menu owns focus; Enter is trusted input on it.
  await remote.keyboard.press('Enter');
  await expect(local.getByRole('button',{name:'Turn on',exact:true})).toBeVisible();
  await local.getByRole('button',{name:'Turn on',exact:true}).click();
  await expect(local.getByRole('dialog',{name:'Schedule message',exact:true})).toBeVisible();
  await local.getByLabel('Message',{exact:true}).fill('Disposable scheduled desktop text edited');
  await local.getByRole('button',{name:'In 1 hour',exact:true}).click();
  await local.getByRole('button',{name:'Schedule',exact:true}).click();
  await expect.poll(async()=> (await local.evaluate(()=>window.companion.status())).state.scheduled.length).toBe(1);
  await expect(remote.locator('footer [role=textbox]')).toHaveText('');
  let status=await local.evaluate(()=>window.companion.status()),id=status.state.scheduled[0].id;
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled-chat'}));
  await expect(local.getByText('Disposable scheduled desktop text edited',{exact:true})).toBeVisible();
  await local.evaluate(id=>window.companion.action({type:'scheduleOpen',id}),id);
  await local.getByLabel('Message',{exact:true}).fill('Edited saved message');
  await local.getByRole('button',{name:'Save',exact:true}).click();
  await expect.poll(async()=> (await local.evaluate(()=>window.companion.status())).state.scheduled[0].text).toBe('Edited saved message');
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled'}));
  await expect(local.getByText('Edited saved message',{exact:true})).toBeVisible();
  // Advance only this disposable fixture's main-process clock. No production
  // fast-forward flag exists and no real account or provider is accessed.
  await app.evaluate(({BrowserWindow,powerMonitor},due)=>{BrowserWindow.getAllWindows()[0].isFocused=()=>true;const actual=Date.now;globalThis.fixtureClock=actual;Date.now=()=>due;},status.state.scheduled[0].due+1000);
  await local.evaluate(()=>window.companion.action({type:'cancelAuto'}));
  await app.evaluate(({BrowserWindow,powerMonitor})=>{BrowserWindow.getAllWindows()[0].show();BrowserWindow.getAllWindows()[0].focus();powerMonitor.emit('resume');});
  await expect(local.getByRole('button',{name:'Not now',exact:true})).toBeVisible();
  await local.getByRole('button',{name:'Not now',exact:true}).click();
  expect(await remote.evaluate(()=>window.fixtureScheduledSent.length)).toBe(0);
  expect(await remote.evaluate(()=>window.fixtureSent.length)).toBe(2);
  status=await local.evaluate(()=>window.companion.status());
  await app.evaluate(({powerMonitor},due)=>{Date.now=()=>due;powerMonitor.emit('resume');},status.state.scheduled[0].due+40_000);
  // Hidden sends immediately, bypassing the countdown under the real rule.
  await app.evaluate(({BrowserWindow,powerMonitor})=>{BrowserWindow.getAllWindows()[0].isFocused=()=>false;BrowserWindow.getAllWindows()[0].hide();powerMonitor.emit('resume');});
  await expect.poll(()=>remote.evaluate(()=>window.fixtureScheduledSent.length),{timeout:15000}).toBe(1);
  await expect.poll(async()=> (await local.evaluate(()=>window.companion.status())).state.scheduled[0].state).toBe('sent');
  await app.evaluate(({BrowserWindow})=>{BrowserWindow.getAllWindows()[0].show();BrowserWindow.getAllWindows()[0].focus();});
  const screenshotDir=join('.local','screenshots');await mkdir(screenshotDir,{recursive:true});
  await remote.evaluate(()=>{const policy=document.createElement('meta');policy.httpEquiv='Content-Security-Policy';policy.content="connect-src 'none'";document.head.append(policy);});
  for(const [index,mime,name] of [[0,'image/png','disposable.png'],[1,'application/pdf','disposable.pdf']]) {
    await local.evaluate(()=>window.companion.action({type:'scheduleOpen'}));
    await expect(local.getByRole('dialog',{name:'Schedule message',exact:true})).toBeVisible();
    const result=await local.evaluate(async ({mime,name})=>{const s=await window.companion.status();return window.companion.scheduleFile(new File([new Uint8Array([1,2,3,4])],name,{type:mime}),s.schedule.editor.nonce);},{mime,name});
    expect(result).toEqual({ok:true});await expect(local.locator('.schedule-file')).toContainText(name);
    await local.getByLabel('Add a caption',{exact:true}).fill('Disposable media caption');
    const due=Date.now()+(index+3)*3600_000;
    expect(await local.evaluate(async due=>{const s=await window.companion.status();return window.companion.action({type:'scheduleSave',nonce:s.schedule.editor.nonce,text:'Disposable media caption',due});},due)).toEqual({ok:true});
    await app.evaluate(({BrowserWindow,powerMonitor},due)=>{Date.now=()=>due;BrowserWindow.getAllWindows()[0].isFocused=()=>false;BrowserWindow.getAllWindows()[0].hide();powerMonitor.emit('resume');},due+1000);
    await expect.poll(()=>remote.evaluate(()=>window.fixtureScheduledSent.length),{timeout:15000}).toBe(index+2);
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled'}));
  await local.screenshot({path:join(screenshotDir,'fixture-global-dark.png')});
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled-chat'}));
  await local.screenshot({path:join(screenshotDir,'fixture-chat-dark.png')});
  await expect.poll(async()=> (await readdir(join(dataDir,'scheduled'))).length).toBe(0);
  expect(await remote.evaluate(()=>window.fixtureSent.length)).toBe(2);
  await closeApp(app,dataDir,'scheduled initial');app=undefined;
  const stored=JSON.parse(await readFile(join(dataDir,'companion.json'),'utf8'));
  const template=stored.scheduled[0];const realNow=Date.now();
  stored.scheduled=[
   {...template,id:randomUUID(),state:'pending',text:'Late restart fixture',due:realNow-3*60_000,sentAt:undefined,attemptId:undefined,attemptedAt:undefined},
   {...template,id:randomUUID(),state:'pending',text:'Missed restart fixture',due:realNow-11*60_000,sentAt:undefined,attemptId:undefined,attemptedAt:undefined},
   {...template,id:randomUUID(),state:'attempting',text:'Interrupted restart fixture',due:realNow-60_000,sentAt:undefined,attemptId:randomUUID(),attemptedAt:realNow-30_000}
  ];stored.scheduledAttempts=[];
  await writeFile(join(dataDir,'companion.json'),JSON.stringify(stored));
  app=await launchApp({chromiumSandbox:true,args:[resolve('.'),'--fixture',`--data-dir=${dataDir}`],cwd:resolve('.')},dataDir);
  await expect.poll(()=>app.windows().some(p=>p.url().includes('fixture.html'))).toBe(true);
  const restartedRemote=app.windows().find(p=>p.url().includes('fixture.html')),restartedLocal=app.windows().find(p=>p.url().includes('/ui/'));
  await restartedRemote.waitForSelector('#companion-overlay');
  await expect.poll(async()=> (await restartedLocal.evaluate(()=>window.companion.status())).state.scheduled.map(j=>j.state).sort(),{timeout:15000}).toEqual(['missed','sent','unknown']);
  expect(await restartedRemote.evaluate(()=>window.fixtureScheduledSent.length)).toBe(1);
  await restartedLocal.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled'}));
  await restartedLocal.screenshot({path:join(screenshotDir,'fixture-attention-dark.png')});
  await restartedRemote.evaluate(()=>{document.querySelector('#main header').style.backgroundColor='rgb(255,255,255)';window.dispatchEvent(new Event('resize'));});
  await expect.poll(async()=> (await restartedLocal.evaluate(()=>window.companion.status())).theme).toBe('light');
  await restartedLocal.screenshot({path:join(screenshotDir,'fixture-attention-light.png')});
  const missed=restartedLocal.locator('article').filter({hasText:'Missed restart fixture'});
  await missed.getByRole('button',{name:'Message actions',exact:true}).click();
  await missed.getByRole('button',{name:'Delete',exact:true}).click();
  await expect(missed.getByText('Delete this scheduled message?',{exact:true})).toBeVisible();
  await missed.getByRole('button',{name:'Keep',exact:true}).click();
  await missed.getByRole('button',{name:'Delete',exact:true}).click();
  await missed.getByRole('alert').getByRole('button',{name:'Delete',exact:true}).click();
  await expect(missed).toHaveCount(0);
  console.log('PASS scheduled restart: late <=10 min sends once, >10 min missed, attempting becomes unknown, no retry, attachment cleanup, inline Delete/Keep, dark/light attention screenshots');
  expect(await restartedRemote.evaluate(()=>window.fixtureSent.length)).toBe(0);
  console.log('PASS scheduled desktop: trusted right-click menu, ordinary Send, cancelled long press, opt-in, composer clearing, edit, global/chat lists, countdown, Not now, wall-clock resume and confirmed text/image/document fixture sends');
 } finally { if(app)await closeApp(app,dataDir,'scheduled');await rm(dataDir,{recursive:true,force:true}); }
}
if(process.argv[1]===new URL(import.meta.url).pathname) await runScheduledDesktop();
