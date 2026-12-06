import {afterEach,beforeEach,expect,test,vi} from 'vitest';
// @ts-expect-error no jsdom typings
import {JSDOM} from 'jsdom';
import {readFileSync,readdirSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {webcrypto,randomUUID} from 'node:crypto';
import {File as NodeFile} from 'node:buffer';
import {ScheduledController} from '../src/main/scheduled-controller';
import {initialState,stateSchema,emptySnapshot,type State,type Panel} from '../src/shared/model';
import type {Store} from '../src/main/store';
vi.mock('electron',()=>({clipboard:{writeText:vi.fn()},dialog:{showOpenDialog:vi.fn()},Notification:{isSupported:()=>false}}));
let dom:any,page:any,controller:ScheduledController,state:State,directory:string,panel:Panel;
let snapshot={...emptySnapshot,name:'Alex',conversationOpen:true,draft:''};
const editor=()=>controller.runtime.editor!;
const save=(text='Native controller text',extra={})=>controller.action({type:'scheduleSave',nonce:editor().nonce,text,due:Math.floor((Date.now()+3600000)/1000)*1000,...extra});
beforeEach(async()=>{
 dom=new JSDOM(readFileSync('tests/fixtures/whatsapp.html','utf8'),{runScripts:'dangerously',url:'https://web.whatsapp.com/'});page=dom.window;page.fixtureNativeEnabled=true;page.document.querySelector('footer [role=textbox]').textContent='';page.HTMLElement.prototype.scrollIntoView=()=>{};page.File=NodeFile;page.Blob=Blob;Object.defineProperty(page,'crypto',{value:webcrypto});
 state=initialState();state.global.scheduledSend=true;directory=await mkdtemp(join(tmpdir(),'native-controller-'));panel=null;snapshot={...emptySnapshot,name:'Alex',conversationOpen:true,draft:''};
 const store={get state(){return state;},durabilityWarning:false,update(fn:(s:State)=>void){const copy=structuredClone(state);fn(copy);state=stateSchema.parse(copy);}} as Store;
 controller=new ScheduledController({store,directory,win:{isFocused:()=>false} as any,execute:script=>page.eval(script),startAtLogin:()=>false,snapshot:()=>snapshot,ready:()=>true,blocked:()=>false,busy:()=>false,publish:()=>{},layout:()=>{},beforeSend:()=>{},panel:()=>panel,open:p=>{panel=p;},draft:async(expected,text)=>{if(snapshot.draft!==expected)throw Error('draft changed');snapshot.draft=text;page.document.querySelector('footer [role=textbox]').textContent=text;}});
 page.fetch=async(url:string)=>controller.files.response(new Request(url));
});
afterEach(async()=>{controller.close();dom.window.close();await rm(directory,{recursive:true,force:true});});
test('controller chooses native text and Undo removes it before restoring text',async()=>{await controller.openEditor();await save();expect(state.scheduled).toHaveLength(0);expect(controller.jobs).toHaveLength(1);expect(controller.jobs[0].route).toBe('native');expect(controller.runtime.notice?.text).toContain('Scheduled in WhatsApp');await controller.action({type:'scheduleJob',id:controller.jobs[0].id,operation:'undo'});expect(page.fixtureNativeItems).toHaveLength(0);expect(snapshot.draft).toBe('Native controller text');});
test('controller edits via unschedule plus schedule and can move native to local under ten minutes',async()=>{
 await controller.openEditor();await save();const first=controller.jobs[0];await controller.openEditor(first.id);await save('Replacement');expect(page.fixtureNativeItems).toHaveLength(1);expect(page.fixtureNativeItems[0].text).toBe('Replacement');expect(page.fixtureNativeItems[0].msgId).not.toBe(first.native?.msgId);
 await controller.openEditor(first.id);await save('Local replacement',{due:Date.now()+300000});expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled).toHaveLength(1);expect(state.scheduled[0]).toMatchObject({route:'local',state:'pending',text:'Local replacement'});
});
test('native cancellation failure leaves editor and original intact',async()=>{await controller.openEditor();await save();const original=page.fixtureNativeItems[0];await controller.openEditor(controller.jobs[0].id);page.fixtureNativeCancelReject=true;await expect(save('Must not replace')).rejects.toThrow('still scheduled');expect(page.fixtureNativeItems).toEqual([original]);expect(editor()).toBeDefined();expect(editor().busy).toBe(false);expect(state.scheduled).toHaveLength(0);});
test('native replacement refusal closes editor into recoverable Not scheduled',async()=>{await controller.openEditor();await save();const id=controller.jobs[0].id;await controller.openEditor(id);page.fixtureNativeReject=true;await save('Rejected edit');expect(controller.runtime.editor).toBeUndefined();expect(controller.jobs).toHaveLength(1);expect(controller.jobs[0]).toMatchObject({state:'failed',text:'Rejected edit',route:'native'});expect(page.fixtureNativeItems).toHaveLength(0);});
test('initial refusal stays inline; explicit Companion fallback leaves only a local copy',async()=>{page.fixtureNativeReject=true;await controller.openEditor();await save();expect(editor()).toMatchObject({nativeRefused:true,nativeRetry:true});expect(controller.jobs[0].state).toBe('failed');await save();expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled).toHaveLength(1);expect(state.scheduled[0].route).toBe('local');});
test('one photo is native and time editing preserves its obtainable attachment',async()=>{await controller.openEditor();await controller.attach(Uint8Array.of(1,2,3),'photo.png','image/png',editor().nonce);await save('Photo caption');const first=controller.jobs[0];expect(first.file?.kind).toBe('image');await controller.openEditor(first.id);expect(editor().file).toEqual(first.file);await save('Photo caption',{due:first.due+60000});expect(page.fixtureNativeItems).toHaveLength(1);expect(controller.jobs[0].file?.id).toBe(first.file?.id);});
test('removing a document from local schedule moves it to native on Save',async()=>{await controller.openEditor();await controller.attach(Uint8Array.of(1),'file.pdf','application/pdf',editor().nonce);await save('Caption');const first=controller.jobs[0];expect(first.route).toBe('local');await controller.openEditor(first.id);await controller.action({type:'scheduleFile',remove:true});await save('Text without document');expect(state.scheduled).toHaveLength(0);expect(page.fixtureNativeItems).toHaveLength(1);expect(controller.jobs[0]).toMatchObject({route:'native',text:'Text without document'});
 // The dropped local copy is deleted now, not left for the next start's collection.
 await vi.waitFor(()=>expect(readdirSync(join(directory,'scheduled')).filter(name=>name.startsWith(first.file!.id))).toEqual([]));});
test('native Send now is rejected in both action routes',async()=>{await controller.openEditor();await save();const id=controller.jobs[0].id;await expect(controller.action({type:'scheduleJob',id,operation:'send'})).rejects.toThrow('cannot be sent now');await controller.openEditor(id);await expect(save('No send now',{sendNow:true})).rejects.toThrow('cannot be sent now');expect(page.fixtureScheduledSent).toHaveLength(0);expect(page.fixtureNativeItems).toHaveLength(1);});

test('failed composer clearing is visible and leaves the accepted native copy outside the local sender',async()=>{
 (controller as any).host.draft=async()=>{throw Error('Composer changed');};await controller.openEditor();await save();expect(controller.runtime.notice?.text).toContain('original draft couldn’t be cleared');expect(controller.jobs[0]).toMatchObject({route:'native',state:'pending'});expect(state.scheduled).toHaveLength(0);
});

test('logout remains visible after the safety switch disables native polling',()=>{(controller as any).host.loggedOut=()=>true;state.global.scheduledSend=false;expect(controller.runtime.loggedOut).toBe(true);expect(controller.runtime.nativeJobs).toHaveLength(0);});

test('delivery during the cancellation refresh aborts Save, preserves Sent and shows the delivered editor',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 const refresh=controller.native.refresh.bind(controller.native);let reads=0;
 vi.spyOn(controller.native,'refresh').mockImplementation(async destination=>{if(++reads===2)page.fixtureNativeDeliver(accepted.native!.msgId);await refresh(destination);});
 await expect(save('Must never resend')).rejects.toThrow('already sent');expect(controller.jobs).toEqual([expect.objectContaining({state:'sent',id:accepted.id})]);expect(editor().deliveredAt).toBeDefined();expect(editor().busy).toBe(false);expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled).toHaveLength(0);
});
test.each(['chat','total'])('native-to-local edit prevalidates %s capacity before cancelling WhatsApp',async limit=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 for(let i=0;i<(limit==='chat'?30:200);i++)state.scheduled.push({id:randomUUID(),route:'local',state:limit==='chat'?'pending':'sent',destination:accepted.destination,text:'Existing local job',due:Date.now()+3600000,createdAt:Date.now(),fingerprint:accepted.fingerprint,...(limit==='total'?{sentAt:Date.now()}:{})});
 const cancel=vi.spyOn(page.require('WAWebUnscheduleMsgAction'),'unscheduleMsgAction');
 await expect(save('Local replacement',{due:Date.now()+300000})).rejects.toThrow('queue is full');expect(cancel).not.toHaveBeenCalled();expect(page.fixtureNativeItems).toHaveLength(1);expect(editor().jobId).toBe(accepted.id);
 state.scheduled=[];await save('Local replacement',{due:Date.now()+300000});expect(state.scheduled).toEqual([expect.objectContaining({id:accepted.id,route:'local',text:'Local replacement'})]);
});
test('failed local save after native cancellation retains a removable recovery intent for retry',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 vi.spyOn(controller.queue,'save').mockImplementationOnce(()=>{throw Error('Save failed');});
 await expect(save('Local replacement',{due:Date.now()+300000})).rejects.toThrow('Save failed');expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled).toEqual([expect.objectContaining({id:accepted.id,state:'failed',native:expect.objectContaining({neverInvoked:true})})]);
 await save('Local replacement',{due:Date.now()+300000});expect(state.scheduled[0]).toMatchObject({id:accepted.id,route:'local',text:'Local replacement'});
});
test('Try again remains native-only when eligibility changes; Companion requires its explicit action',async()=>{
 page.fixtureNativeReject=true;await controller.openEditor();await save();const refusedId=controller.jobs[0].id;
 await save('Refused retry',{due:Date.now()+300000,retryNative:true});expect(editor()).toMatchObject({nativeRefused:true,nativeIntentId:refusedId,busy:false});expect(state.scheduled).toEqual([expect.objectContaining({route:'native',state:'failed'})]);expect(page.fixtureNativeItems).toHaveLength(0);
 await save('Explicit Companion',{due:Date.now()+300000});expect(state.scheduled).toEqual([expect.objectContaining({route:'local',text:'Explicit Companion'})]);
});
test('native waiting result releases the popover without awaiting a hung draft clear',async()=>{
 await controller.openEditor();(controller as any).host.draft=()=>new Promise(()=>{});
 vi.spyOn(controller.native,'schedule').mockImplementation(async job=>({...job,route:'native',state:'waiting-whatsapp',native:{nonce:randomUUID(),baseline:[]}}));
 await save();expect(controller.runtime.editor).toBeUndefined();expect(controller.runtime.notice?.text).toBe('Waiting for WhatsApp');
});
test('editing an accepted copy at WhatsApp capacity reuses only that confirmed native slot',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];
 for(let i=0;i<29;i++)page.fixtureNativeItems.push({msgId:`existing-${i}`,chatId:accepted.destination.wid,status:'PENDING',scheduledTimestampS:Math.floor(Date.now()/1000)+7200,type:'chat',text:`Other ${i}`});
 await controller.openEditor(accepted.id);expect(controller.runtime.nativeAvailability.count).toBe(30);await save('Edited at capacity');expect(page.fixtureNativeItems).toHaveLength(30);expect(state.scheduled).toHaveLength(0);expect(controller.jobs.find(j=>j.id===accepted.id)).toMatchObject({route:'native',text:'Edited at capacity'});
});

test('explicit Companion fallback of a proven pre-invocation refusal works while disconnected and unhealthy',async()=>{
 await controller.openEditor();page.fixtureNativeEnabled=false;
 // The preview was native; the last-moment native gate refuses without invocation.
 vi.spyOn(controller.native,'refresh').mockResolvedValue(undefined);
 await save();expect(editor().nativeRefused).toBe(true);expect(state.scheduled[0].native?.neverInvoked).toBe(true);
 (controller as any).host.ready=()=>false;controller.native.availability={...controller.native.availability,connected:false,healthy:false};
 await save('Offline explicit fallback');expect(state.scheduled).toEqual([expect.objectContaining({route:'local',text:'Offline explicit fallback'})]);expect(page.fixtureNativeItems).toHaveLength(0);
});

// S2: accepted native copies are not stored in the 200-item manifest.
test('native-to-native edit reserves manifest capacity and recovery before cancelling',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 for(let i=0;i<200;i++)state.scheduled.push({id:randomUUID(),route:'local',state:'sent',destination:accepted.destination,text:'Existing local job',due:Date.now()+3600000,createdAt:Date.now(),sentAt:Date.now(),fingerprint:accepted.fingerprint});
 const cancel=vi.spyOn(page.require('WAWebUnscheduleMsgAction'),'unscheduleMsgAction');
 await expect(save('Native replacement')).rejects.toThrow('queue is full');expect(cancel).not.toHaveBeenCalled();expect(page.fixtureNativeItems).toHaveLength(1);expect(state.scheduled).toHaveLength(200);
 state.scheduled.pop();vi.spyOn(controller.native,'schedule').mockRejectedValueOnce(Error('Replacement failed'));
 await expect(save('Recoverable native replacement')).rejects.toThrow('Replacement failed');expect(cancel).toHaveBeenCalledOnce();expect(page.fixtureNativeItems).toHaveLength(0);
 expect(state.scheduled).toHaveLength(200);expect(state.scheduled.find(j=>j.id===accepted.id)).toMatchObject({route:'native',state:'failed',text:'Recoverable native replacement',native:{neverInvoked:true}});
 await save('Retried native replacement');expect(page.fixtureNativeItems.map((i:any)=>i.text)).toEqual(['Retried native replacement']);expect(state.scheduled).toHaveLength(199);
});
// S3: timeout releases the editor, but the cancellation receipt still settles.
test('late cancellation retains the edited intent and a later Save finishes exactly once',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 vi.useFakeTimers();page.Date.now=Date.now;page.setTimeout=setTimeout;page.clearTimeout=clearTimeout;
 try {
  const host=(controller as any).host,execute=host.execute;
  host.execute=(script:string)=>execute(script.includes('"phase":"cancel"')?script.replace(/"deadline":\d+/,`"deadline":${Date.now()+20}`):script);
  const action=page.require('WAWebUnscheduleMsgAction'),original=action.unscheduleMsgAction;
  const cancel=vi.spyOn(action,'unscheduleMsgAction').mockImplementation(async(...args:unknown[])=>{await new Promise(r=>setTimeout(r,100));return original(...args);});
  const saving=save('Surviving edit'),failure=expect(saving).rejects.toThrow('Waiting for WhatsApp to remove it');
  await vi.advanceTimersByTimeAsync(20);await failure;
  expect(editor().busy).toBe(false);expect(page.fixtureNativeItems).toHaveLength(1);
  expect(state.scheduled.find(j=>j.id===accepted.id)).toMatchObject({text:'Surviving edit',state:'waiting-whatsapp',native:{cancelling:true}});
  const stillWaiting=save('Surviving edit'),waiting=expect(stillWaiting).rejects.toThrow('Waiting for WhatsApp to remove it');await waiting;expect(cancel).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(100);await controller.native.refresh(accepted.destination);
  expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled.find(j=>j.id===accepted.id)).toMatchObject({text:'Surviving edit',state:'failed',native:{neverInvoked:true}});
  await save('Surviving edit');expect(cancel).toHaveBeenCalledOnce();expect(page.fixtureNativeItems.map((i:any)=>i.text)).toEqual(['Surviving edit']);expect(state.scheduled).toHaveLength(0);expect(controller.runtime.editor).toBeUndefined();
 } finally {vi.useRealTimers();}
});
// S4: closing the editor must not delete a file owned by a durable cancelling intent.
test('closing after a cancellation timeout keeps the replacement attachment',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 await controller.attach(new Uint8Array([137,80,78,71,13,10,26,10]),'photo.png','image/png',editor().nonce);const file=editor().file!;
 vi.useFakeTimers();page.Date.now=Date.now;page.setTimeout=setTimeout;page.clearTimeout=clearTimeout;
 try {
  const host=(controller as any).host,execute=host.execute;
  host.execute=(script:string)=>execute(script.includes('"phase":"cancel"')?script.replace(/"deadline":\d+/,`"deadline":${Date.now()+20}`):script);
  const action=page.require('WAWebUnscheduleMsgAction'),original=action.unscheduleMsgAction;
  vi.spyOn(action,'unscheduleMsgAction').mockImplementation(async(...args:unknown[])=>{await new Promise(r=>setTimeout(r,100));return original(...args);});
  const saving=save('Photo edit'),failure=expect(saving).rejects.toThrow('Waiting for WhatsApp to remove it');
  await vi.advanceTimersByTimeAsync(20);await failure;
  expect(state.scheduled.find(j=>j.id===accepted.id)?.file?.id).toBe(file.id);
  const remove=vi.spyOn((controller as any).files,'remove');controller.closeEditor();
  expect(remove).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(100);
 } finally {vi.useRealTimers();}
});
