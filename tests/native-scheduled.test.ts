import {afterEach,beforeEach,expect,test,vi} from 'vitest';
// @ts-expect-error no jsdom typings
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {NativeScheduled} from '../src/main/native-scheduled';
import {initialState,stateSchema,type State} from '../src/shared/model';
import type {ScheduledJob} from '../src/shared/scheduled-message';
import {ScheduledQueue} from '../src/main/scheduled-queue';
let dom:any,page:any,native:NativeScheduled,state:State,connected:boolean,durable:boolean,shortDeadline:boolean;
const update=(fn:(s:State)=>void)=>{const copy=structuredClone(state);fn(copy);state=stateSchema.parse(copy);};
const job=():ScheduledJob=>({id:randomUUID(),route:'local',state:'pending',destination:{wid:'123456@c.us',title:'Alex',kind:'direct'},text:'Native service fixture',due:Math.floor((Date.now()+3600000)/1000)*1000,createdAt:Date.now(),fingerprint:'scheduled-local-v1|2.3000.1030000000'});
function fakeClock(){vi.useFakeTimers();page.Date.now=Date.now;page.setTimeout=setTimeout;page.clearTimeout=clearTimeout;}
function create(){return new NativeScheduled({read:()=>state,update,durable:()=>durable,execute:script=>page.eval(shortDeadline&&script.includes('"phase":"schedule"')?script.replace(/"deadline":\d+/,`"deadline":${Date.now()+20}`):script),enabled:()=>true,connected:()=>connected,blocked:()=>false,publish:vi.fn(),fatal:vi.fn()});}
beforeEach(async()=>{dom=new JSDOM(readFileSync('tests/fixtures/whatsapp.html','utf8'),{runScripts:'dangerously',url:'https://web.whatsapp.com/'});page=dom.window;page.fixtureNativeEnabled=true;state=initialState();state.global.scheduledSend=true;connected=true;durable=true;shortDeadline=false;native=create();await native.refresh(job().destination);});
afterEach(()=>{dom.window.close();vi.useRealTimers();vi.restoreAllMocks();});
test('accepted schedules use WhatsApp as source of truth; companion persists no mirror',async()=>{
 const original=job();const result=await native.schedule(original);expect(result).toMatchObject({id:original.id,route:'native',state:'pending',text:original.text});expect(state.scheduled).toHaveLength(0);expect(native.jobs).toHaveLength(1);expect(native.jobs[0].native?.msgId).toBe(page.fixtureNativeItems[0].msgId);
 const restarted=create();await restarted.refresh(original.destination);expect(restarted.jobs).toHaveLength(1);expect(restarted.jobs[0].text).toBe(original.text);expect(JSON.stringify(state)).not.toContain('SECRET');
});
test('late native confirmation remains outside the local queue across restart',async()=>{
 fakeClock();shortDeadline=true;page.fixtureNativeDelay=100;const original=job(),scheduled=native.schedule(original);await vi.advanceTimersByTimeAsync(20);expect(await scheduled).toMatchObject({state:'waiting-whatsapp',route:'native'});expect(state.scheduled[0].native?.settled).not.toBe(true);
 const send=vi.fn();const queue=new ScheduledQueue({read:()=>state,update,durable:()=>true,ready:()=>true,active:()=>false,composing:()=>false,blocked:()=>false,send,publish:()=>{},removeFile:()=>{}});
 state.scheduled[0].due=Date.now()-700000;queue.start();await vi.advanceTimersByTimeAsync(30);queue.close();expect(send).not.toHaveBeenCalled();expect(state.scheduled[0].state).toBe('waiting-whatsapp');state.scheduled[0].due=original.due;
 native=create();await vi.advanceTimersByTimeAsync(110);await native.refresh(original.destination);expect(native.jobs[0]).toMatchObject({state:'pending',id:original.id});expect(state.scheduled).toHaveLength(0);expect(page.fixtureNativeItems).toHaveLength(1);
});
test('unknown handoff cannot fall back or delete while WhatsApp may still hold it',async()=>{
 fakeClock();shortDeadline=true;page.fixtureNativeDelay=150;const scheduled=native.schedule(job());await vi.advanceTimersByTimeAsync(20);const result=await scheduled;await expect(native.remove(result)).rejects.toThrow('Waiting for WhatsApp');expect(state.scheduled[0].route).toBe('native');await vi.advanceTimersByTimeAsync(180);
});
test('settled refusal keeps recoverable content; removal proves no copy before fallback',async()=>{
 page.fixtureNativeReject=true;const original=job();expect(await native.schedule(original)).toMatchObject({state:'failed',native:{settled:true}});expect(state.scheduled[0].text).toBe(original.text);expect(native.jobs).toHaveLength(1);
 await native.remove(native.jobs[0]);expect(state.scheduled).toHaveLength(0);expect(page.fixtureNativeItems).toHaveLength(0);
});
test('native edit is confirmed unschedule then new schedule; rejected cancellation leaves old copy',async()=>{
 const original=job(),accepted=await native.schedule(original),oldId=accepted.native!.msgId;
 page.fixtureNativeCancelReject=true;await expect(native.remove(accepted)).rejects.toThrow('still scheduled');expect(page.fixtureNativeItems).toHaveLength(1);expect(page.fixtureNativeItems[0].msgId).toBe(oldId);
 page.fixtureNativeCancelReject=false;await native.remove(accepted);expect(page.fixtureNativeItems).toHaveLength(0);
 const replacement=await native.schedule({...original,text:'Changed',due:original.due+60000});expect(replacement).toMatchObject({text:'Changed',state:'pending'});expect(page.fixtureNativeItems).toHaveLength(1);expect(page.fixtureNativeItems[0].msgId).not.toBe(oldId);
});
test('edit accepted cancellation then refused replacement stays Not scheduled',async()=>{
 const original=job(),accepted=await native.schedule(original);await native.remove(accepted);page.fixtureNativeReject=true;const replacement=await native.schedule({...original,text:'Changed'});
 expect(replacement).toMatchObject({text:'Changed',state:'failed',route:'native'});expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled[0].text).toBe('Changed');
});
test('phone items merge without duplicating owned items; phone media editing is disabled',async()=>{
 await native.schedule(job());page.fixtureNativeItems.push({msgId:'phone-photo',chatId:'999999@g.us',status:'PENDING',scheduledTimestampS:Math.floor(Date.now()/1000)+5000,type:'image',text:'Phone photo'});await native.refresh();expect(native.jobs).toHaveLength(2);expect(native.jobs.find(j=>j.text==='Phone photo')).toMatchObject({nativeKind:'image',editable:false,destination:{wid:'999999@g.us'}});
});
test('deletion is not Sent; actual delivered chat message is Sent',async()=>{
 const original=job(),accepted=await native.schedule(original);await native.remove(accepted);expect(native.jobs).toHaveLength(0);
 const second=await native.schedule(job());page.fixtureNativeDeliver(second.native!.msgId);await native.refresh();expect(native.jobs).toHaveLength(1);expect(native.jobs[0].state).toBe('sent');native.forgetSent();expect(native.jobs).toHaveLength(0);
});
test('offline retains list, disables cancellation; logout hides it until relink',async()=>{
 const accepted=await native.schedule(job());connected=false;await native.refresh();expect(native.jobs).toHaveLength(1);await expect(native.remove(accepted)).rejects.toThrow('Needs WhatsApp connected');
 connected=true;page.document.body.insertAdjacentHTML('beforeend','<div data-testid=qrcode></div>');await native.refresh();expect(native.loggedOut).toBe(true);expect(native.jobs).toHaveLength(0);page.document.querySelector('[data-testid=qrcode]').remove();await native.refresh();expect(native.jobs).toHaveLength(1);
});
test('durability failure happens before any native invocation',async()=>{durable=false;await expect(native.schedule(job())).rejects.toThrow('durably');expect(page.fixtureNativeItems).toHaveLength(0);expect(state.scheduled[0].route).toBe('native');});

test('delivery discovered by remove preserves Sent evidence and refuses cancellation',async()=>{
 const accepted=await native.schedule(job());page.fixtureNativeDeliver(accepted.native!.msgId);
 const cancel=vi.spyOn(page.require('WAWebUnscheduleMsgAction'),'unscheduleMsgAction');
 await expect(native.remove(accepted)).rejects.toThrow('already sent');expect(cancel).not.toHaveBeenCalled();expect(native.jobs).toEqual([expect.objectContaining({id:accepted.id,state:'sent'})]);
});
test('ambiguous media reconciliation remains waiting and cannot release a local fallback',async()=>{
 const original=job();original.file={id:randomUUID(),hash:'a'.repeat(64),name:'photo.png',mime:'image/png',kind:'image',size:1};
 const intent={...original,route:'native' as const,state:'waiting-whatsapp' as const,native:{nonce:randomUUID(),baseline:[],neverInvoked:false}};
 update(s=>{s.scheduled.push(intent);});page.__companionNativeReceipts={[intent.native.nonce]:{done:true,invoked:true}};
 for(const msgId of ['ambiguous-one','ambiguous-two'])page.fixtureNativeItems.push({msgId,chatId:original.destination.wid,status:'PENDING',scheduledTimestampS:original.due/1000,type:'image',text:original.text});
 await native.refresh(original.destination);expect(state.scheduled[0]).toMatchObject({state:'waiting-whatsapp'});expect(state.scheduled[0].native?.settled).not.toBe(true);
 await expect(native.remove(state.scheduled[0])).rejects.toThrow('Waiting for WhatsApp');expect(page.fixtureNativeItems).toHaveLength(2);
 // An older refusal must also become unresolved if ambiguous records arrive late.
 update(s=>{s.scheduled[0].state='failed';s.scheduled[0].native!.settled=true;});
 await native.refresh(original.destination);expect(state.scheduled[0]).toMatchObject({state:'waiting-whatsapp',native:{settled:false}});
 await expect(native.remove(state.scheduled[0])).rejects.toThrow('Waiting for WhatsApp');
});
test('durability failures leave removable never-invoked intents, and preserve local jobs during conversion',async()=>{
 durable=false;const original=job();await expect(native.schedule(original)).rejects.toThrow('durably');
 expect(state.scheduled[0]).toMatchObject({state:'failed',native:{neverInvoked:true,settled:true}});
 connected=false;native.availability.healthy=false;native=create();await native.remove(state.scheduled[0]);expect(state.scheduled).toHaveLength(0);
 connected=true;update(s=>{s.scheduled.push(original);});await expect(native.schedule({...original,text:'Edited'})).rejects.toThrow('durably');expect(state.scheduled).toEqual([original]);expect(page.fixtureNativeItems).toHaveLength(0);
});
test('pre-invocation refusal can be removed after restart while disconnected and unhealthy',async()=>{
 page.fixtureNativeEnabled=false;const result=await native.schedule(job());expect(result).toMatchObject({state:'failed',native:{neverInvoked:true}});
 native=create();connected=false;native.availability.healthy=false;await native.remove(state.scheduled[0]);expect(state.scheduled).toHaveLength(0);
});
test('oversized native text keeps a bounded preview, disables Edit and still permits Delete',async()=>{
 page.fixtureNativeItems.push({msgId:'oversized',chatId:'123456@c.us',status:'PENDING',scheduledTimestampS:Math.floor(Date.now()/1000)+3600,type:'chat',text:'x'.repeat(8001)});
 await native.refresh();const item=native.jobs[0];expect(item.text).toHaveLength(8000);expect(item.editable).toBe(false);await native.remove(item);expect(page.fixtureNativeItems).toHaveLength(0);
});
test('ten-second scheduling deadline releases the UI while snapshot reconciliation continues',async()=>{
 vi.useFakeTimers();let calls=0,resolveSnapshot:(value:unknown)=>void=()=>{};
 const service=new NativeScheduled({read:()=>state,update,durable:()=>true,execute:async()=>{calls++;if(calls===1){await new Promise(r=>setTimeout(r,10000));return {outcome:'waiting',invoked:true};}return new Promise(r=>{resolveSnapshot=r;});},enabled:()=>true,connected:()=>true,blocked:()=>false,publish:()=>{},fatal:()=>{}});
 let done=false;const pending=service.schedule(job()).then(result=>{done=true;return result;});
 await vi.advanceTimersByTimeAsync(10000);await vi.advanceTimersByTimeAsync(0);
 expect(done).toBe(true);expect(await pending).toMatchObject({state:'waiting-whatsapp'});expect(service.busy).toBe(false);expect(calls).toBe(2);
 resolveSnapshot({});await Promise.resolve();
});

test('delivery during the native cancel call also preserves Sent and forbids replacement',async()=>{
 const accepted=await native.schedule(job()),cancel=page.require('WAWebUnscheduleMsgAction'),original=cancel.unscheduleMsgAction;
 vi.spyOn(cancel,'unscheduleMsgAction').mockImplementation((...args:unknown[])=>{page.fixtureNativeDeliver(accepted.native!.msgId);return original(...args);});
 await expect(native.remove(accepted)).rejects.toThrow('already sent');expect(native.jobs).toEqual([expect.objectContaining({state:'sent',id:accepted.id})]);
});
test('an item that disappears before cancellation is not accepted as a confirmed cancellation',async()=>{
 const accepted=await native.schedule(job());page.fixtureNativeItems=[];const cancel=vi.spyOn(page.require('WAWebUnscheduleMsgAction'),'unscheduleMsgAction');
 await expect(native.remove(accepted)).rejects.toThrow('removed in WhatsApp');expect(cancel).not.toHaveBeenCalled();
});

// S1: a phone photo can arrive before the unfinished Companion media upload.
test('a provisional media match never becomes an authoritative ID before late ambiguity',async()=>{
 const original=job();original.file={id:randomUUID(),hash:'a'.repeat(64),name:'photo.png',mime:'image/png',kind:'image',size:1};
 const intent={...original,route:'native' as const,state:'waiting-whatsapp' as const,native:{nonce:randomUUID(),baseline:[],neverInvoked:false}};
 update(s=>{s.scheduled.push(intent);});page.__companionNativeReceipts={[intent.native.nonce]:{done:false,invoked:true}};
 const item=(msgId:string)=>({msgId,chatId:original.destination.wid,status:'PENDING',scheduledTimestampS:original.due/1000,type:'image',text:original.text});
 page.fixtureNativeItems.push(item('phone-photo'));await native.refresh(original.destination);
 expect(state.scheduled[0]).toMatchObject({state:'waiting-whatsapp'});expect(state.scheduled[0].native?.msgId).toBeUndefined();
 expect(native.jobs.find(j=>j.native?.msgId==='phone-photo')?.id).not.toBe(original.id);
 page.fixtureNativeItems.push(item('companion-photo'));page.__companionNativeReceipts[intent.native.nonce].done=true;await native.refresh(original.destination);
 expect(state.scheduled[0]).toMatchObject({id:original.id,state:'waiting-whatsapp',native:{settled:false}});
 const cancel=vi.spyOn(page.require('WAWebUnscheduleMsgAction'),'unscheduleMsgAction');
 await expect(native.remove(state.scheduled[0],true)).rejects.toThrow('Waiting for WhatsApp');expect(cancel).not.toHaveBeenCalled();expect(page.fixtureNativeItems.map((i:any)=>i.msgId)).toEqual(['phone-photo','companion-photo']);
});
