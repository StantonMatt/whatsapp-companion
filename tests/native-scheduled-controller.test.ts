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
function createPage(){
 dom=new JSDOM(readFileSync('tests/fixtures/whatsapp.html','utf8'),{runScripts:'dangerously',url:'https://web.whatsapp.com/'});page=dom.window;page.fixtureNativeEnabled=true;page.document.querySelector('footer [role=textbox]').textContent='';page.HTMLElement.prototype.scrollIntoView=()=>{};page.File=NodeFile;page.Blob=Blob;Object.defineProperty(page,'crypto',{value:webcrypto});
}
function createController(){
 const store={get state(){return state;},durabilityWarning:false,update(fn:(s:State)=>void){const copy=structuredClone(state);fn(copy);state=stateSchema.parse(copy);}} as Store;
 controller=new ScheduledController({store,directory,win:{isFocused:()=>false} as any,execute:script=>page.eval(script),startAtLogin:()=>false,snapshot:()=>snapshot,ready:()=>true,blocked:()=>false,busy:()=>false,publish:()=>{},layout:()=>{},beforeSend:()=>{},panel:()=>panel,open:p=>{panel=p;},draft:async(expected,text)=>{if(snapshot.draft!==expected)throw Error('draft changed');snapshot.draft=text;page.document.querySelector('footer [role=textbox]').textContent=text;}});
 page.fetch=async(url:string)=>controller.files.response(new Request(url));
}
beforeEach(async()=>{
 createPage();state=initialState();state.global.scheduledSend=true;directory=await mkdtemp(join(tmpdir(),'native-controller-'));panel=null;snapshot={...emptySnapshot,name:'Alex',conversationOpen:true,draft:''};createController();
});
afterEach(async()=>{vi.restoreAllMocks();controller.close();dom.window.close();await rm(directory,{recursive:true,force:true});});
test('controller chooses native text and Undo removes it before restoring text',async()=>{await controller.openEditor();await save();expect(state.scheduled).toHaveLength(0);expect(controller.jobs).toHaveLength(1);expect(controller.jobs[0].route).toBe('native');expect(controller.runtime.notice?.text).toContain('Scheduled in WhatsApp');await controller.action({type:'scheduleJob',id:controller.jobs[0].id,operation:'undo'});expect(page.fixtureNativeItems).toHaveLength(0);expect(snapshot.draft).toBe('Native controller text');});
test('losing WhatsApp on save keeps the draft out of both queues until explicit fallback',async()=>{
 await controller.openEditor();
 page.fixtureNativeConnected=false;
 await save('Keep draft',{requireNative:true});
 expect(editor()).toMatchObject({nativeRefused:true,nativeRetry:true,nativeError:'routeChanged',busy:false});
 expect(controller.jobs).toHaveLength(0);
 expect(state.scheduled).toHaveLength(0);
 await save('Keep draft',{requireNative:false});
 expect(state.scheduled).toEqual([expect.objectContaining({route:'local',state:'pending',text:'Keep draft'})]);
 expect(page.fixtureNativeItems).toHaveLength(0);
});
test('a lost native preview cannot cancel an accepted message. Retry replaces it once',async()=>{
 await controller.openEditor();await save('Original');
 const original=structuredClone(page.fixtureNativeItems[0]);
 await controller.openEditor(controller.jobs[0].id);
 page.fixtureNativeConnected=false;
 await save('Edited',{requireNative:true});
 expect(editor().nativeError).toBe('routeChanged');
 expect(page.fixtureNativeItems).toEqual([original]);
 expect(state.scheduled).toHaveLength(0);
 page.fixtureNativeConnected=true;
 await save('Edited',{requireNative:true});
 expect(page.fixtureNativeItems.map((item:any)=>item.text)).toEqual(['Edited']);
 expect(state.scheduled).toHaveLength(0);
});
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
 await save('Refused retry',{due:Date.now()+300000,requireNative:true});expect(editor()).toMatchObject({nativeRefused:true,nativeIntentId:refusedId,busy:false});expect(state.scheduled).toEqual([expect.objectContaining({route:'native',state:'failed'})]);expect(page.fixtureNativeItems).toHaveLength(0);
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
async function restartCancelling(removed:boolean,prepare=()=>{}){
 await controller.openEditor();await save();const accepted=controller.jobs[0],items=structuredClone(page.fixtureNativeItems);
 const intent=controller.native.validateIntent({...accepted,text:'Restart edit',due:accepted.due+3600000});intent.native={nonce:randomUUID(),baseline:[],msgId:accepted.native!.msgId,settled:false,cancelling:true};
 state=structuredClone({...state,scheduled:[intent]});controller.close();dom.window.close();createPage();page.fixtureNativeItems=removed?[]:items;prepare();createController();
 await controller.native.refresh();return accepted;
}
test.each(['on restart','on the next refresh'])('delivery while Companion was closed prevents a second schedule when found %s',async timing=>{
 const accepted=await restartCancelling(false,()=>{
  const original=page.fixtureNativeItems[0];
  vi.spyOn(Date,'now').mockReturnValue(original.scheduledTimestampS*1000+300000);
  page.Date.now=Date.now;
  page.fixtureNativeDeliver(original.msgId);
  if(timing==='on the next refresh')vi.spyOn(page.require('WAWebCollections').Msg,'get').mockReturnValueOnce(undefined);
 });
 if(timing==='on the next refresh'){
  expect(state.scheduled[0].reason).toContain('Check the chat');
  await controller.native.refresh();
 }
 expect(state.scheduled).toEqual([]);
 // Only the edited text survived restart. Never show that unsent text as Sent.
 expect(controller.jobs).toEqual([]);
 await expect(controller.openEditor(accepted.id)).rejects.toThrow('cannot be edited');
 expect(page.fixtureNativeItems).toEqual([]);expect(page.fixtureScheduledSent).toEqual([]);
});
test.each(['opening','editing'])('late delivery while %s a recovered edit reports the original as sent',async timing=>{
 const accepted=await restartCancelling(true);
 if(timing==='editing')await controller.openEditor(accepted.id);
 const msgId=accepted.native!.msgId;
 page.fixtureNativeItems.push({msgId,chatId:accepted.destination.wid,text:accepted.text});
 page.fixtureNativeDeliver(msgId);
 if(timing==='opening')await expect(controller.openEditor(accepted.id)).rejects.toThrow('already sent');
 else {
  await controller.native.refresh();
  expect(editor().originalSent).toBe(true);
  await expect(save('Stale edit')).rejects.toThrow('already sent');
 }
 expect(controller.jobs).toEqual([]);expect(state.scheduled).toEqual([]);expect(page.fixtureNativeItems).toEqual([]);
});
test('a recovered edit cannot replace the original if it turns up again in an unloaded chat',async()=>{
 const accepted=await restartCancelling(true);
 await controller.openEditor(accepted.id);
 const store=page.require('WAWebSchemaScheduledMsgRevealKey');
 vi.spyOn(store,'getScheduledMsgRevealKeyTable').mockReturnValue({all:async()=>[{msgId:accepted.native!.msgId}]});
 await expect(save('Unsafe local edit',{due:Date.now()+300000})).rejects.toThrow('Waiting for WhatsApp');
 expect(state.scheduled).toEqual([expect.objectContaining({route:'native',text:'Restart edit'})]);
});
test.each([true,false])('a dropped edit frees only unreferenced files (shared with original: %s)',async shared=>{
 await controller.openEditor();
 if(shared)await controller.attach(Uint8Array.of(1,2,3),'photo.png','image/png',editor().nonce);
 await save();
 const original=controller.jobs[0];
 const file=original.file??await controller.files.copyBytes(Uint8Array.of(1,2,3),'edit.png','image/png');
 const intent=controller.native.validateIntent({...original,file});
 intent.native={nonce:randomUUID(),baseline:[],msgId:original.native!.msgId,cancelling:true};
 state.scheduled=[intent];
 await controller.native.refresh();
 expect(state.scheduled).toEqual([]);
 const exists=()=>readdirSync(join(directory,'scheduled')).some(name=>name.startsWith(file.id));
 if(shared){expect(controller.jobs[0].file?.id).toBe(file.id);expect(exists()).toBe(true);}
 else await vi.waitFor(()=>expect(exists()).toBe(false));
});
test('restart without a cancellation receipt recovers the removed original and Save schedules the edit once',async()=>{
 const accepted=await restartCancelling(true);
 expect(state.scheduled).toEqual([expect.objectContaining({id:accepted.id,text:'Restart edit',state:'failed',reason:expect.stringContaining('Check the chat'),native:expect.objectContaining({msgId:accepted.native!.msgId,settled:true,neverInvoked:true})})]);
 await controller.native.refresh(accepted.destination);expect(page.fixtureNativeItems).toHaveLength(0);
 await controller.openEditor(accepted.id);const schedule=vi.spyOn(page.require('WAWebSendScheduledMsgAction'),'sendScheduledTextMsgToChat');
 await save(editor().text,{requireNative:true});expect(schedule).toHaveBeenCalledOnce();expect(page.fixtureNativeItems.map((i:any)=>i.text)).toEqual(['Restart edit']);expect(state.scheduled).toHaveLength(0);
});
test.each(['save','delete'])('restart without a cancellation receipt restores the scheduled original for %s',async operation=>{
 const accepted=await restartCancelling(false);
 expect(state.scheduled).toHaveLength(0);expect(controller.jobs).toEqual([expect.objectContaining({id:accepted.id,text:accepted.text,state:'pending',editable:true})]);
 if(operation==='save'){await controller.openEditor(accepted.id);await save('New edit');expect(page.fixtureNativeItems.map((i:any)=>i.text)).toEqual(['New edit']);}
 else {await controller.action({type:'scheduleJob',id:accepted.id,operation:'discard'});expect(page.fixtureNativeItems).toHaveLength(0);}
 expect(state.scheduled).toHaveLength(0);
});
test.each(['unloaded chat','untitled chat','undecryptable item'])('restart preserves cancellation when the store retains an original hidden by %s',async condition=>{
 const accepted=await restartCancelling(false,()=>{
  const chats=page.require('WAWebCollections').Chat,get=chats.get;
  if(condition==='unloaded chat')vi.spyOn(chats,'get').mockReturnValue(undefined);
  if(condition==='untitled chat')vi.spyOn(chats,'get').mockImplementation((id:unknown)=>({...get(id),formattedTitle:'',name:'',contact:{name:''}}));
  if(condition==='undecryptable item')vi.spyOn(page.require('WAWebScheduledMsgStore'),'getScheduledMsgDataForChat').mockResolvedValue([]);
 });
 expect(controller.native.availability.healthy).toBe(true);
 expect(state.scheduled[0]).toMatchObject({id:accepted.id,text:'Restart edit',state:'waiting-whatsapp',native:{cancelling:true}});
 await controller.openEditor(accepted.id);await expect(save('Unsafe local edit',{due:Date.now()+300000})).rejects.toThrow();
 expect(state.scheduled).toEqual([expect.objectContaining({route:'native',native:expect.objectContaining({cancelling:true})})]);expect(page.fixtureNativeItems).toHaveLength(1);
});
test('restart preserves cancellation when an enabled store read has not occurred',async()=>{
 const accepted=await restartCancelling(false,()=>{state.global.scheduledSend=false;});
 expect(controller.native.availability.healthy).toBe(true);
 expect(state.scheduled[0]).toMatchObject({id:accepted.id,state:'waiting-whatsapp',native:{cancelling:true}});expect(page.fixtureNativeItems).toHaveLength(1);
 state.global.scheduledSend=true;await controller.native.refresh();expect(state.scheduled).toHaveLength(0);expect(controller.jobs[0]).toMatchObject({id:accepted.id,state:'pending'});
});
test('restart preserves cancellation when reading the native store fails',async()=>{
 const accepted=await restartCancelling(false,()=>{vi.spyOn(page.require('WAWebSchemaScheduledMsgRevealKey'),'getScheduledMsgRevealKeyTable').mockReturnValue({all:async()=>{throw Error('Store unavailable');}});});
 expect(controller.native.availability.healthy).toBe(false);expect(state.scheduled[0]).toMatchObject({id:accepted.id,native:{cancelling:true}});expect(page.fixtureNativeItems).toHaveLength(1);
});
test.each(['during cancel','after cancel returns'])('a snapshot started in flight cannot reconcile a missing receipt %s',async timing=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 const host=(controller as any).host,execute=host.execute;
 let started!:()=>void,snapshotReady!:()=>void,cancelReturned!:()=>void,finishCancel!:(result:unknown)=>void,finishSnapshot!:()=>void,released=false;
 const cancelling=new Promise<void>(resolve=>{started=resolve;});
 const snapshotStarted=new Promise<void>(resolve=>{snapshotReady=resolve;}),returned=new Promise<void>(resolve=>{cancelReturned=resolve;});
 const refresh=controller.native.refresh.bind(controller.native);
 vi.spyOn(controller.native,'refresh').mockImplementation(destination=>{if(released)cancelReturned();return refresh(destination);});
 host.execute=(script:string)=>{if(script.includes('"phase":"cancel"')){started();return new Promise(resolve=>{finishCancel=resolve;});}return execute(script);};
 const saving=save('In-flight edit'),failure=expect(saving).rejects.toThrow('Waiting for WhatsApp to remove it');await cancelling;
 host.execute=(script:string)=>script.includes('"phase":"snapshot"')?execute(script).then((result:unknown)=>new Promise(resolve=>{finishSnapshot=()=>resolve(result);snapshotReady();})):execute(script);
 const refreshing=controller.native.refresh(accepted.destination);await snapshotStarted;
 if(timing==='after cancel returns'){released=true;finishCancel({outcome:'waiting',invoked:true});await returned;}
 finishSnapshot();await refreshing;
 expect(state.scheduled).toEqual([expect.objectContaining({id:accepted.id,text:'In-flight edit',native:expect.objectContaining({cancelling:true})})]);
 host.execute=execute;
 if(timing==='during cancel'){
  // The page registers its pending receipt before returning the waiting result.
  page.__companionNativeReceipts={[state.scheduled[0].native!.nonce]:{done:false,invoked:true}};finishCancel({outcome:'waiting',invoked:true});
 }
 await failure;
 // The call has now returned; a later fresh page with no receipt can reconcile.
 dom.window.close();createPage();await controller.native.refresh(accepted.destination);
 expect(state.scheduled[0]).toMatchObject({text:'In-flight edit',native:{neverInvoked:true}});
});
test('a snapshot started before the cancelling intent cannot infer a lost unrequested receipt',async()=>{
 await controller.openEditor();await save();const accepted=controller.jobs[0];await controller.openEditor(accepted.id);
 const host=(controller as any).host,execute=host.execute,validate=controller.native.validateIntent.bind(controller.native),refresh=controller.native.refresh.bind(controller.native);
 let validations=0,capture=false,cancelFinished=false,finishSnapshot!:()=>void,reachedRefresh!:()=>void;
 const returned=new Promise<void>(resolve=>{reachedRefresh=resolve;});
 vi.spyOn(controller.native,'refresh').mockImplementation(destination=>{if(cancelFinished)reachedRefresh();return refresh(destination);});
 host.execute=(script:string)=>{
  if(script.includes('"phase":"cancel"'))return execute(script).then((result:unknown)=>{cancelFinished=true;return result;});
  if(capture&&script.includes('"phase":"snapshot"'))return execute(script).then((result:unknown)=>new Promise(resolve=>{finishSnapshot=()=>resolve(result);}));
  return execute(script);
 };
 vi.spyOn(controller.native,'validateIntent').mockImplementation(job=>{const intent=validate(job);if(++validations===2){capture=true;void controller.native.refresh(job.destination);}return intent;});
 const saving=save('Edit kept across stale poll'),failure=expect(saving).rejects.toThrow('Waiting for WhatsApp to remove it');
 await returned;finishSnapshot();await failure;
 expect(state.scheduled[0]).toMatchObject({id:accepted.id,text:'Edit kept across stale poll',native:{cancelling:true}});
 host.execute=execute;await controller.native.refresh(accepted.destination);
 expect(state.scheduled[0]).toMatchObject({text:'Edit kept across stale poll',native:{neverInvoked:true}});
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
