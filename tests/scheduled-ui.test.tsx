// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ScheduleEditor } from '../src/ui/scheduled';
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
