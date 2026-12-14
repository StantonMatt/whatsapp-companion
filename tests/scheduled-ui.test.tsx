// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ScheduleEditor, ScheduledSetting, ScheduledList } from '../src/ui/scheduled';
import { actionSchema, initialState, type Status, type Action }  from '../src/shared/model';
let root: Root, host: HTMLDivElement;
const send = vi.fn<(action:Action,inline?:unknown)=>Promise<boolean>>(async()=>true);
const status = (): Status => ({sequence:1,state:{...initialState(),global:{...initialState().global,scheduledSend:true}},runtimePaused:false,chat:{chatId:null,name:'Alex',kind:'direct',ready:true,canSendSticker:true},keys:{openai:false,anthropic:false},secureStorage:false,fixture:true,message:'',pending:null,schedule:{editor:{nonce:'550e8400-e29b-41d4-a716-446655440000',destination:{wid:'123456@c.us',title:'Alex',kind:'direct'},fingerprint:'scheduled-local-v1|1.2.3',text:'Original',due:Date.now()+3600_000}}});
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);send.mockReset();send.mockResolvedValue(true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const draw=(s=status())=>act(()=>root.render(<ScheduleEditor status={s} act={send}/>));
function input(selector:string,value:string) {act(()=>{const node=host.querySelector<HTMLInputElement>(selector)!;Object.getOwnPropertyDescriptor(node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));});}
function button(label:string) {return [...host.querySelectorAll('button')].find(b=>b.textContent===label||b.getAttribute('aria-label')===label)!;}
test.each(['date','time'])('clearing %s still permits Cancel, Close and Escape with a schema-valid close action',type=>{
 for(const close of ['Cancel','Close','Escape']) {
  draw();input(`input[type=${type}]`,'');
  act(()=>{if(close==='Escape')document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));else button(close).click();});
  const action=send.mock.calls.at(-1)![0];expect(action).toMatchObject({type:'scheduleClose',text:'Original',due:undefined});expect(actionSchema.safeParse(action).success).toBe(true);
 }
});
test('Send now submits current editor text as one validated save-and-send action',async()=>{
 const s=status();s.schedule!.editor!.jobId='550e8400-e29b-41d4-a716-446655440001';draw(s);input('textarea','Current edited message');
 await act(async()=>button('Send now').click());expect(send).toHaveBeenLastCalledWith(expect.objectContaining({type:'scheduleSave',text:'Current edited message',sendNow:true}),expect.any(Function));expect(actionSchema.safeParse(send.mock.calls.at(-1)![0]).success).toBe(true);
});
test('Send now cannot bypass empty-content validation',()=>{const s=status();s.schedule!.editor!.jobId='550e8400-e29b-41d4-a716-446655440001';draw(s);input('textarea',' ');expect(button('Send now').disabled).toBe(true);});
test.each([['textarea','Latest text'],['input[type=date]','2026-12-10'],['input[type=time]','15:42']])('mirrors %s before immediate navigation can unmount the editor', (selector,value)=>{
 const s=status();s.schedule!.editor!.due=new Date(2026,11,5,10,0).getTime();draw(s);input(selector,value);const date=host.querySelector<HTMLInputElement>('input[type=date]')!.value,time=host.querySelector<HTMLInputElement>('input[type=time]')!.value;
 const expected={type:'scheduleUpdate',nonce:s.schedule!.editor!.nonce,text:selector==='textarea'?value:'Original',due:new Date(`${date}T${time}`).getTime()};
 expect(send).toHaveBeenLastCalledWith(expected);act(()=>root.render(null));expect(send).toHaveBeenLastCalledWith(expected);
});
test('time-only changes still require discard confirmation after main mirrors the new due time',()=>{
 const s=status();s.schedule!.editor!.jobId='550e8400-e29b-41d4-a716-446655440001';draw(s);
 const current=host.querySelector<HTMLInputElement>('input[type=time]')!.value;input('input[type=time]',current==='15:42'?'15:43':'15:42');
 const update=send.mock.calls.at(-1)![0];expect(update.type).toBe('scheduleUpdate');s.schedule!.editor!.due=update.type==='scheduleUpdate'?update.due:undefined;draw(s);
 act(()=>button('Cancel').click());expect(host.textContent).toContain('Discard changes?');expect(send.mock.calls.some(([a])=>a.type==='scheduleClose')).toBe(false);
});
test('an untouched saved schedule does not prompt just because its timestamp contains seconds',()=>{
 const s=status();s.schedule!.editor!.jobId='550e8400-e29b-41d4-a716-446655440001';s.schedule!.editor!.due=Date.UTC(2026,11,10,15,42,23,456);draw(s);
 act(()=>button('Cancel').click());expect(send).toHaveBeenLastCalledWith(expect.objectContaining({type:'scheduleClose'}));expect(host.textContent).not.toContain('Discard changes?');
});

test('native route previews recompute for content and offline status; saved native editor has no Send now',()=>{
 const s=status();s.schedule!.nativeAvailability={account:true,healthy:true,chat:true,media:true,connected:true,count:0,min:600,max:1209600};draw(s);expect(host.textContent).toContain('Sent by WhatsApp · your computer can be off');
 s.schedule!.nativeAvailability.connected=false;draw(s);expect(host.textContent).toContain('WhatsApp isn’t connected.');expect(host.textContent).toContain('Sent by Companion · keep it running');
 s.schedule!.nativeAvailability.connected=true;s.schedule!.editor!.native=true;s.schedule!.editor!.jobId='550e8400-e29b-41d4-a716-446655440001';draw(s);expect(button('Send now')).toBeUndefined();
});
test('Schedule and Retry require WhatsApp when promised, only explicit fallback allows Companion',async()=>{
 const s=status();
 s.schedule!.nativeAvailability={account:true,healthy:true,chat:true,media:true,connected:true,count:0,min:600,max:1209600};
 draw(s);
 const click=async(label:string,requireNative:boolean)=>{
   await act(async()=>button(label).click());
   expect(actionSchema.parse(send.mock.calls.at(-1)![0])).toMatchObject({type:'scheduleSave',requireNative});
 };
 await click('Schedule',true);
 Object.assign(s.schedule!.editor!,{nativeRefused:true,nativeError:'routeChanged',nativeRetry:true});
 draw(s);
 expect(host.textContent).toContain('Companion needs this computer to stay on.');
 await click('Try again',true);
 await click('Schedule with Companion',false);
});
test('native busy disables fields, close and Escape until the handoff completes',()=>{
 const s=status();s.schedule!.editor!.busy=true;draw(s);expect(button('Close').disabled).toBe(true);expect(host.querySelector('textarea')!.matches(':disabled')).toBe(true);expect(host.textContent).toContain('Scheduling…');
 act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));expect(send).not.toHaveBeenCalled();
});
test('native refusal is explicit, with Companion primary and conditional Try again',()=>{
 const s=status();s.schedule!.editor!.nativeError='refusedReason';s.schedule!.editor!.nativeRefused=true;s.schedule!.editor!.nativeRetry=true;draw(s);expect(host.textContent).toContain('WhatsApp couldn’t schedule it');expect(button('Schedule with Companion')).toBeDefined();expect(button('Try again')).toBeDefined();
 s.schedule!.editor!.nativeRetry=false;draw(s);expect(button('Try again')).toBeUndefined();
});

test('retrying a refused item without a native copy does not subtract a WhatsApp slot',()=>{
 const s=status(),id='550e8400-e29b-41d4-a716-446655440001';s.schedule!.nativeAvailability={account:true,healthy:true,chat:true,media:true,connected:true,count:30,min:600,max:1209600};s.schedule!.editor!.jobId=id;s.schedule!.editor!.native=true;s.schedule!.editor!.nativeRefused=false;
 s.schedule!.nativeJobs=[{id,route:'native',state:'failed',destination:s.schedule!.editor!.destination,text:'Original',due:Date.now()+3600000,createdAt:Date.now(),fingerprint:'scheduled-local-v1|1.2.3',native:{nonce:id,baseline:[],settled:true}}];
 draw(s);expect(host.textContent).toContain('Sent by Companion · keep it running');expect(host.textContent).toContain('This chat has 30 messages scheduled in WhatsApp.');
 s.schedule!.nativeJobs[0]={...s.schedule!.nativeJobs[0],state:'pending',nativeKind:'text',native:{nonce:id,baseline:[],settled:true,msgId:'confirmed-native'}};draw(s);expect(host.textContent).toContain('Sent by WhatsApp · your computer can be off');
});
test('turn-off confirmation counts only accepted native schedules, excluding refused and uncertain intents',()=>{
 const s=status(),base={id:'550e8400-e29b-41d4-a716-446655440001',route:'native' as const,destination:s.schedule!.editor!.destination,text:'Original',due:Date.now()+3600000,createdAt:Date.now(),fingerprint:'scheduled-local-v1|1.2.3'};
 s.schedule!.nativeJobs=[{...base,state:'pending',native:{nonce:base.id,baseline:[],settled:true,msgId:'accepted'}},{...base,id:'550e8400-e29b-41d4-a716-446655440002',state:'failed',native:{nonce:base.id,baseline:[],settled:true}},{...base,id:'550e8400-e29b-41d4-a716-446655440003',state:'waiting-whatsapp',native:{nonce:base.id,baseline:[],msgId:'uncertain'}}];
 act(()=>root.render(<ScheduledSetting status={s} act={send}/>));act(()=>host.querySelector<HTMLInputElement>('input')!.click());expect(host.textContent).toContain('1 scheduled in WhatsApp will still be sent;');expect(host.textContent).not.toContain('3 scheduled in WhatsApp');
});
test('offline native recovery buttons prioritize the connection tooltip',()=>{
 const s=status();s.panel='scheduled';s.schedule!.connected=false;s.schedule!.nativeJobs=[{id:'550e8400-e29b-41d4-a716-446655440001',route:'native',state:'failed',destination:s.schedule!.editor!.destination,text:'Failed native',due:Date.now()+3600000,createdAt:Date.now(),fingerprint:'scheduled-local-v1|1.2.3',editable:false}];
 act(()=>root.render(<ScheduledList status={s} act={send}/>));for(const label of ['Try again','Schedule with Companion']){expect(button(label).disabled).toBe(true);expect(button(label).title).toBe('Needs WhatsApp connected');}
});

test('a lost cancellation receipt warns about possible delivery in the list and editor',()=>{
 const s=status(),e=s.schedule!.editor!,reason='The original may have been sent. Check the chat before scheduling again.';
 s.panel='scheduled';s.schedule!.connected=true;e.jobId=e.nonce;e.native=true;
 s.schedule!.nativeJobs=[{...e,id:e.nonce,due:e.due!,createdAt:Date.now(),route:'native',state:'failed',reason,native:{nonce:e.nonce,baseline:[],cancelling:true,neverInvoked:true,msgId:'original'}}];
 act(()=>root.render(<ScheduledList status={s} act={send}/>));expect(host.textContent).toContain(reason);
 draw(s);expect(host.textContent).toContain(reason);
});
