import { expect } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchApp, closeApp } from './desktop-harness.mjs';
export async function runScheduledDesktop() {
 const dataDir=await mkdtemp(join(tmpdir(),'companion-scheduled-'));
 const wav=Buffer.alloc(44+48000*2*10);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);for(let i=0;i<48000*10;i++)wav.writeInt16LE(Math.round(Math.sin(i*2*Math.PI*440/48000)*12000),44+i*2);const audioPath=join(dataDir,'fake-mic.wav');await writeFile(audioPath,wav);
 const mediaArgs=['--disable-gpu','--ozone-platform=x11','--use-fake-device-for-media-stream',`--use-file-for-fake-audio-capture=${audioPath}`];
 let app;
 try {
  app=await launchApp({chromiumSandbox:true,args:[...mediaArgs,resolve('.'),'--fixture',`--data-dir=${dataDir}`],cwd:resolve('.')},dataDir);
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
  await app.evaluate(({BrowserWindow})=>{Date.now=globalThis.fixtureClock;BrowserWindow.getAllWindows()[0].show();BrowserWindow.getAllWindows()[0].focus();});
  await local.evaluate(()=>window.companion.action({type:'panel',panel:null}));
  // Empty-composer mic menu records only in Companion, never on WhatsApp.
  await remote.evaluate(()=>{window.fixtureVoiceTest=true;document.querySelector('footer [role=textbox]').dispatchEvent(new Event('input',{bubbles:true}));});
  await remote.locator('footer .fixture-voice').click({button:'right'});await remote.keyboard.press('Enter');
  await expect(local.getByRole('dialog',{name:'Schedule voice message',exact:true})).toBeVisible();
  await expect(local.getByRole('timer')).toContainText('0:02',{timeout:10000});
  await local.screenshot({path:join(screenshotDir,'fixture-voice-recording.png')});
  await local.getByRole('button',{name:'Pause recording',exact:true}).click();
  await expect(local.getByRole('button',{name:'Play',exact:true})).toBeVisible();
  let voiceStatus=await local.evaluate(()=>window.companion.status());
  expect(voiceStatus.schedule.editor.file.kind).toBe('voice');expect(voiceStatus.schedule.editor.file.duration).toBeGreaterThan(1);expect(voiceStatus.schedule.editor.file.mime).toBe('audio/ogg; codecs=opus');
  expect(await remote.evaluate(()=>window.fixtureNativeRecorderOpened??0)).toBe(0);
  await local.getByRole('button',{name:'Play',exact:true}).click();await expect.poll(()=>local.locator('audio').evaluate(a=>a.currentTime)).toBeGreaterThan(.1);
  await local.getByRole('button',{name:'Pause',exact:true}).click();
  await local.keyboard.press('Escape');await expect(local.getByText('Discard this voice message?',{exact:true})).toBeVisible();await expect(local.getByRole('button',{name:'Keep',exact:true})).toBeFocused();await local.keyboard.press('Escape');await expect(local.getByText('Discard this voice message?',{exact:true})).toHaveCount(0);
  await local.getByRole('button',{name:'Continue recording',exact:true}).click();await expect(local.getByRole('timer')).toContainText('0:04',{timeout:10000});
  // Hiding pauses and persists, including the second take.
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide());
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.editor.voice.recording).toBe(false);
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.editor.file.duration).toBeGreaterThan(3);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await local.getByRole('button',{name:'In 1 hour',exact:true}).click();expect(await local.evaluate(async due=>{const s=await window.companion.status();return window.companion.action({type:'scheduleSave',nonce:s.schedule.editor.nonce,text:'',due});},Date.now()+6*3600_000)).toEqual({ok:true});
  voiceStatus=await local.evaluate(()=>window.companion.status());const voiceJob=voiceStatus.state.scheduled.find(j=>j.file?.kind==='voice');expect(voiceJob).toBeTruthy();
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled-chat'}));await expect(local.locator('.voice-player')).toHaveCount(1);await local.screenshot({path:join(screenshotDir,'fixture-voice-chat.png')});
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled'}));await local.screenshot({path:join(screenshotDir,'fixture-voice-global.png')});
  await app.evaluate(({BrowserWindow,powerMonitor},due)=>{Date.now=()=>due;BrowserWindow.getAllWindows()[0].isFocused=()=>false;BrowserWindow.getAllWindows()[0].hide();powerMonitor.emit('resume');},voiceJob.due+1000);
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).state.scheduled.find(j=>j.id===voiceJob.id).state,{timeout:15000}).toBe('sent');
  expect(await remote.evaluate(()=>window.fixtureScheduledSent.at(-1))).toMatchObject({type:'ptt',mime:'audio/ogg; codecs=opus',waveform:expect.any(Array)});
  await app.evaluate(({BrowserWindow})=>{Date.now=globalThis.fixtureClock;BrowserWindow.getAllWindows()[0].show();});
  // MP3 follows AUDIO; WAV uses document because WhatsApp rejects inline WAV.
  const mp3=await readFile(resolve('tests/fixtures/tone.mp3'));
  for(const [index,bytes,name,mime,type] of [[0,wav,'saved-tone.wav','audio/wav','document'],[1,mp3,'saved-tone.mp3','audio/mpeg','audio']]) {
   await local.evaluate(()=>window.companion.action({type:'scheduleOpen'}));
   expect(await local.evaluate(async ({bytes,name,mime})=>{const s=await window.companion.status();return window.companion.scheduleFile(new File([new Uint8Array(bytes)],name,{type:mime}),s.schedule.editor.nonce);},{bytes:Array.from(bytes),name,mime})).toEqual({ok:true});
   expect((await local.evaluate(()=>window.companion.status())).schedule.editor.file.kind).toBe(type);
   const audioDue=Date.now()+(index+7)*3600_000;expect(await local.evaluate(async due=>{const s=await window.companion.status();return window.companion.action({type:'scheduleSave',nonce:s.schedule.editor.nonce,text:'',due});},audioDue)).toEqual({ok:true});
   await app.evaluate(({BrowserWindow,powerMonitor},due)=>{Date.now=()=>due;BrowserWindow.getAllWindows()[0].hide();powerMonitor.emit('resume');},audioDue+1000);
   await expect.poll(()=>remote.evaluate(()=>window.fixtureScheduledSent.at(-1)),{timeout:15000}).toMatchObject({type,mime,name});
   await app.evaluate(({BrowserWindow})=>{Date.now=globalThis.fixtureClock;BrowserWindow.getAllWindows()[0].show();});await local.evaluate(()=>window.companion.action({type:'panel',panel:null}));
  }
  // Both empty-composer menu choices are keyboard accessible.
  await remote.locator('footer .fixture-voice').focus();await remote.keyboard.press('Shift+F10');await remote.keyboard.press('ArrowDown');await remote.keyboard.press('Enter');
  await expect(local.getByRole('dialog',{name:'Schedule message',exact:true})).toBeVisible();await local.getByRole('button',{name:'Cancel',exact:true}).click();
  // A chat switch, lock and suspend all pause the same durable draft.
  await local.evaluate(()=>window.companion.action({type:'scheduleOpen',voice:true}));await expect(local.getByRole('timer')).toContainText('0:02',{timeout:10000});
  await remote.locator('#group').click();await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.editor).toBeUndefined();
  await remote.locator('#friend').click();await expect(local.getByRole('dialog',{name:'Schedule voice message',exact:true})).toBeVisible();await expect(local.getByRole('button',{name:'Play',exact:true})).toBeVisible();
  for(const event of ['lock-screen','suspend']){await local.getByRole('button',{name:'Continue recording',exact:true}).click();await expect(local.getByRole('button',{name:'Pause recording',exact:true})).toBeVisible();await app.evaluate(({powerMonitor},event)=>powerMonitor.emit(event),event);await expect(local.getByRole('button',{name:'Play',exact:true})).toBeVisible();}
  await local.getByRole('button',{name:'Continue recording',exact:true}).click();await expect(local.getByRole('button',{name:'Pause recording',exact:true})).toBeVisible();
  await remote.evaluate(()=>{const timer=document.createElement('span');timer.setAttribute('role','timer');timer.textContent='0:00';timer.id='native-recorder-test';document.querySelector('#main footer').append(timer);});
  await expect(local.getByRole('button',{name:'Play',exact:true})).toBeVisible();await remote.evaluate(()=>document.querySelector('#native-recorder-test').remove());
  await local.getByRole('button',{name:'Cancel',exact:true}).click();await local.getByRole('button',{name:'Discard',exact:true}).click();
  await expect.poll(async()=>(await readdir(join(dataDir,'voice-drafts'))).length).toBe(0);
  await remote.locator('footer .fixture-voice').click();expect(await remote.evaluate(()=>window.fixtureNativeRecorderOpened)).toBe(1);
  console.log('PASS scheduled voice: mic menu, immediate trusted recording, Ogg/Opus remux, playback, discard/Keep focus, resume, hide pause, PTT, saved MP3 inline AUDIO and WAV document');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled'}));
  await local.screenshot({path:join(screenshotDir,'fixture-global-dark.png')});
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled-chat'}));
  await local.screenshot({path:join(screenshotDir,'fixture-chat-dark.png')});
  await expect.poll(async()=> (await readdir(join(dataDir,'scheduled'))).length).toBe(0);
  expect(await remote.evaluate(()=>window.fixtureSent.length)).toBe(2);
  // Slice 2: all routes run through Companion's trusted UI and native fake
  // modules. No real account, server API, flag override or microphone is used.
  await remote.evaluate(()=>{window.fixtureNativeEnabled=true;document.querySelector('footer [role=textbox]').textContent='';});
  await local.evaluate(()=>window.companion.action({type:'scheduleOpen'}));
  await expect(local.getByText('Sent by WhatsApp · your computer can be off',{exact:true})).toBeVisible();
  await local.getByLabel('Message',{exact:true}).fill('Disposable native text');
  await local.getByRole('button',{name:'In 1 hour',exact:true}).click();
  await local.screenshot({path:join(screenshotDir,'fixture-native-popover.png')});
  await local.getByRole('button',{name:'Schedule',exact:true}).click();
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.editor).toBeUndefined();
  await expect.poll(()=>remote.evaluate(()=>window.fixtureNativeItems.length)).toBe(1);
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.nativeJobs[0]?.state).toBe('pending');
  await expect(composer).toHaveText('');
  await expect(local.getByRole('button',{name:'Undo',exact:true})).toBeVisible();
  await local.getByRole('button',{name:'Undo',exact:true}).click();
  await expect.poll(()=>remote.evaluate(()=>window.fixtureNativeItems.length)).toBe(0);
  await expect(composer).toHaveText('Disposable native text');
  await local.evaluate(()=>window.companion.action({type:'scheduleOpen'}));
  await local.getByRole('button',{name:'Schedule',exact:true}).click();
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.editor).toBeUndefined();
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled-chat'}));
  await expect(local.getByText('Disposable native text',{exact:true})).toBeVisible();
  let nativeStatus=await local.evaluate(()=>window.companion.status());
  const nativeText=nativeStatus.schedule.nativeJobs.find(j=>j.text==='Disposable native text');
  expect(await local.evaluate(id=>window.companion.action({type:'scheduleOpen',id}),nativeText.id)).toEqual({ok:true});
  await expect(local.getByRole('button',{name:'Send now',exact:true})).toHaveCount(0);
  await local.getByLabel('Message',{exact:true}).fill('Edited native text');
  await local.getByRole('button',{name:'Save',exact:true}).click();
  await expect.poll(()=>remote.evaluate(()=>window.fixtureNativeItems.map(x=>x.text))).toEqual(['Edited native text']);
  await remote.evaluate(()=>window.fixtureNativeDeliver(window.fixtureNativeItems[0].msgId));
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.nativeJobs.find(j=>j.text==='Edited native text')?.state).toBe('sent');
  await local.evaluate(()=>window.companion.action({type:'scheduleOpen'}));
  nativeStatus=await local.evaluate(()=>window.companion.status());
  expect(await local.evaluate(async nonce=>window.companion.scheduleFile(new File([new Uint8Array([1,2,3,4])],'native.png',{type:'image/png'}),nonce),nativeStatus.schedule.editor.nonce)).toEqual({ok:true});
  await local.getByLabel('Add a caption',{exact:true}).fill('Native photo caption');
  await local.getByRole('button',{name:'Schedule',exact:true}).click();
  await expect.poll(async()=>(await local.evaluate(()=>window.companion.status())).schedule.editor).toBeUndefined();
  await local.evaluate(()=>window.companion.action({type:'panel',panel:'scheduled'}));
  const nativePhoto=local.locator('article').filter({hasText:'Native photo caption'});
  await expect(nativePhoto).toBeVisible();await nativePhoto.getByRole('button',{name:'Message actions',exact:true}).click();await nativePhoto.getByRole('button',{name:'Delete',exact:true}).click();
  await expect(nativePhoto.getByRole('button',{name:'Keep',exact:true})).toBeFocused();
  await expect(nativePhoto.getByText('Delete this scheduled message? It’s removed from WhatsApp too.',{exact:true})).toBeVisible();
  await nativePhoto.getByRole('alert').getByRole('button',{name:'Delete',exact:true}).click();await expect.poll(()=>remote.evaluate(()=>window.fixtureNativeItems.length)).toBe(0);
  await local.evaluate(()=>window.companion.action({type:'scheduleOpen'}));
  nativeStatus=await local.evaluate(()=>window.companion.status());
  expect(await local.evaluate(async nonce=>window.companion.scheduleFile(new File([new Uint8Array([1,2,3,4])],'native.pdf',{type:'application/pdf'}),nonce),nativeStatus.schedule.editor.nonce)).toEqual({ok:true});
  await expect(local.getByText('WhatsApp doesn’t schedule documents.',{exact:true})).toBeVisible();
  await local.getByRole('button',{name:'Remove file',exact:true}).click();
  const shortTime=new Date(Date.now()+5*60000);await local.getByLabel('Time',{exact:true}).fill(`${String(shortTime.getHours()).padStart(2,'0')}:${String(shortTime.getMinutes()).padStart(2,'0')}`);
  await expect(local.getByText('WhatsApp needs at least 10 minutes.',{exact:true})).toBeVisible();
  await local.getByRole('button',{name:'Cancel',exact:true}).click();
  await remote.evaluate(()=>{window.fixtureNativeEnabled=false;});
  console.log('PASS native: native text, Undo restores draft, edit unschedules then replaces, delivery receipt, native photo Delete/Keep focus, document and <10-minute local route, no native Send now');
  await closeApp(app,dataDir,'scheduled initial');app=undefined;
  const stored=JSON.parse(await readFile(join(dataDir,'companion.json'),'utf8'));
  const template=stored.scheduled[0];const realNow=Date.now();
  stored.scheduled=[
   {...template,id:randomUUID(),state:'pending',text:'Late restart fixture',due:realNow-3*60_000,sentAt:undefined,attemptId:undefined,attemptedAt:undefined},
   {...template,id:randomUUID(),state:'pending',text:'Missed restart fixture',due:realNow-11*60_000,sentAt:undefined,attemptId:undefined,attemptedAt:undefined},
   {...template,id:randomUUID(),state:'attempting',text:'Interrupted restart fixture',due:realNow-60_000,sentAt:undefined,attemptId:randomUUID(),attemptedAt:realNow-30_000}
  ];stored.scheduledAttempts=[];
  await writeFile(join(dataDir,'companion.json'),JSON.stringify(stored));
  app=await launchApp({chromiumSandbox:true,args:[...mediaArgs,resolve('.'),'--fixture',`--data-dir=${dataDir}`],cwd:resolve('.')},dataDir);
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
