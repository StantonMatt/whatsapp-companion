import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptySnapshot, initialState, stateSchema, type Panel, type State } from '../src/shared/model';
import { ScheduledController } from '../src/main/scheduled-controller';
import type { Store } from '../src/main/store';
vi.mock('electron',()=>({clipboard:{writeText:vi.fn()},dialog:{showOpenDialog:vi.fn()},Notification:{isSupported:()=>false}}));
let directory:string,controller:ScheduledController;
let state=initialState(),panel:Panel=null;
let durabilityWarning=false;
const destination={wid:'123456@c.us',title:'Alex',kind:'direct'};
const execute=vi.fn<(script:string)=>Promise<any>>(async()=>({destination,fingerprint:'scheduled-local-v1|1.2.3',draft:'Original draft'}));
const draft=vi.fn(async()=>{}),publish=vi.fn(),beforeSend=vi.fn();
let snapshot={...emptySnapshot,name:'Alex',draft:'Original draft'};
beforeEach(async()=>{
 snapshot={...emptySnapshot,name:'Alex',draft:'Original draft'};beforeSend.mockReset();durabilityWarning=false;
 directory=await mkdtemp(join(tmpdir(),'schedule-controller-'));state=initialState();state.global.scheduledSend=true;panel=null;draft.mockReset();draft.mockResolvedValue(undefined);publish.mockReset();execute.mockReset();execute.mockResolvedValue({destination,fingerprint:'scheduled-local-v1|1.2.3',draft:'Original draft'});
 const store={get state(){return state;},get durabilityWarning(){return durabilityWarning;},update(change:(s:State)=>void){const next=structuredClone(state);change(next);state=stateSchema.parse(next);}} as Store;
 controller=new ScheduledController({store,directory,win:{isFocused:()=>false} as any,execute,startAtLogin:()=>false,snapshot:()=>snapshot,ready:()=>true,blocked:()=>false,busy:()=>false,publish,layout:vi.fn(),beforeSend,panel:()=>panel,open:p=>{panel=p;},draft});
});
afterEach(async()=>{controller.close();vi.useRealTimers();await rm(directory,{recursive:true,force:true});});
test('module identity authorizes an empty/historyless chat without local-ID shortcuts',async()=>{await controller.openEditor();expect(controller.runtime.editor?.destination).toEqual(destination);expect(panel).toBe('schedule-compose');expect(state.scheduled).toHaveLength(0);});
test('runtime publications do not alias mutable editor/file state',async()=>{await controller.openEditor();const previous=controller.runtime;await controller.attach(Uint8Array.of(1,2,3),'note.txt','text/plain',previous.editor!.nonce);expect(previous.editor?.file).toBeUndefined();expect(controller.runtime.editor?.file?.name).toBe('note.txt');});
test('save requires the current one-use editor nonce and clears only the original draft after persistence',async()=>{await controller.openEditor();const editor=controller.runtime.editor!;await expect(controller.action({type:'scheduleSave',nonce:'550e8400-e29b-41d4-a716-446655440000',text:'Scheduled',due:Date.now()+3600_000})).rejects.toThrow('changed');expect(draft).not.toHaveBeenCalled();await controller.action({type:'scheduleSave',nonce:editor.nonce,text:'Scheduled',due:Date.now()+3600_000});expect(state.scheduled[0]).toMatchObject({destination,text:'Scheduled',state:'pending'});expect(draft).toHaveBeenCalledWith('Original draft','',destination,'scheduled-local-v1|1.2.3');});
test('cancel preserves edited text in the original chat and creates no durable job',async()=>{await controller.openEditor();const e=controller.runtime.editor!;await controller.action({type:'scheduleUpdate',nonce:e.nonce,text:'Kept draft',due:Date.now()+3600_000});await controller.action({type:'scheduleClose'});expect(draft).toHaveBeenCalledWith('Original draft','Kept draft',destination,'scheduled-local-v1|1.2.3');expect(state.scheduled).toHaveLength(0);});

test('saving refuses a same-name chat with a different WID',async()=>{await controller.openEditor();const editor=controller.runtime.editor!;execute.mockResolvedValueOnce({destination:{...destination,wid:'999999@c.us'},fingerprint:editor.fingerprint,draft:'Original draft'});await expect(controller.action({type:'scheduleSave',nonce:editor.nonce,text:'Hello',due:Date.now()+3600_000})).rejects.toThrow('conversation changed');expect(state.scheduled).toHaveLength(0);expect(draft).not.toHaveBeenCalled();});

test('local controls IME composition holds a due job until composition ends',async()=>{vi.useFakeTimers();state.scheduled.push({id:'550e8400-e29b-41d4-a716-446655440000',route:'local',state:'pending',destination:{...destination,kind:'direct'},text:'IME fixture',due:Date.now(),createdAt:Date.now(),fingerprint:'scheduled-local-v1|1.2.3'});await controller.action({type:'scheduleComposition',composing:true});controller.start();await vi.advanceTimersByTimeAsync(2000);expect(state.scheduled[0].state).toBe('pending');expect(execute).not.toHaveBeenCalled();await controller.action({type:'scheduleComposition',composing:false});await vi.advanceTimersByTimeAsync(0);expect(execute).toHaveBeenCalledOnce();});

test('preparation spanning suspend marks an undispatched job missed',async()=>{
 vi.useFakeTimers();const due=Date.now();let resume!:()=>void;beforeSend.mockImplementationOnce(()=>new Promise<undefined>(r=>{resume=()=>r(undefined);}));
 state.scheduled.push({id:'550e8400-e29b-41d4-a716-446655440000',route:'local',state:'pending',destination:{...destination,kind:'direct'},text:'Hello',due,createdAt:due,fingerprint:'scheduled-local-v1|1.2.3'});
 controller.queue.wake();await vi.advanceTimersByTimeAsync(0);expect(beforeSend).toHaveBeenCalledOnce();vi.setSystemTime(due+600_001);resume();await vi.advanceTimersByTimeAsync(0);
 expect(execute).not.toHaveBeenCalled();expect(state.scheduled[0].state).toBe('missed');
});
test('send page deadline is bounded by the original grace deadline',async()=>{
 vi.useFakeTimers();const due=Date.now()-599_000;state.scheduled.push({id:'550e8400-e29b-41d4-a716-446655440000',route:'local',state:'pending',destination:{...destination,kind:'direct'},text:'Hello',due,createdAt:due,fingerprint:'scheduled-local-v1|1.2.3'});
 execute.mockResolvedValueOnce({outcome:'not-sent',code:'draft'});controller.queue.wake();await vi.advanceTimersByTimeAsync(0);expect(execute.mock.calls[0][0]).toContain('"deadline":'+(due+600_000));
});
test.each(['attempting','sent','unknown','failed','missed'] as const)('undo refuses %s even during the original notice',async terminal=>{
 await controller.openEditor();await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Saved',due:Date.now()+3600_000});
 snapshot.draft='';state.scheduled[0].state=terminal;const id=state.scheduled[0].id;const restoreCount=draft.mock.calls.length;
 await expect(controller.action({type:'scheduleJob',id,operation:'undo'})).rejects.toThrow('draft changed');expect(state.scheduled).toHaveLength(1);expect(draft).toHaveBeenCalledTimes(restoreCount);
});
test('beginning dispatch invalidates undo even when a draft rejection returns the job to waiting',async()=>{
 vi.useFakeTimers();await controller.openEditor();await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Saved',due:Date.now()+3600_000});const id=state.scheduled[0].id;
 snapshot.draft='';execute.mockResolvedValueOnce({outcome:'not-sent',code:'draft'});await controller.action({type:'scheduleJob',id,operation:'send'});await vi.advanceTimersByTimeAsync(0);
 expect(state.scheduled[0].state).toBe('waiting-draft');expect(controller.runtime.notice).toBeUndefined();await expect(controller.action({type:'scheduleJob',id,operation:'undo'})).rejects.toThrow('draft changed');
});
test('Send now persists edited text and attachment before dispatch even for an overdue job',async()=>{
 vi.useFakeTimers();await controller.openEditor();await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Old',due:Date.now()+3600_000});const id=state.scheduled[0].id;
 state.scheduled[0].due=Date.now()-700_000;state.scheduled[0].state='missed';await controller.openEditor(id);await controller.attach(Uint8Array.of(1),'new.txt','text/plain',controller.runtime.editor!.nonce);
 execute.mockClear();execute.mockImplementationOnce(async()=>{expect(state.scheduled[0]).toMatchObject({text:'Edited',state:'attempting',file:{name:'new.txt'}});return {outcome:'confirmed',code:'Sent'};});
 await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Edited',due:Date.now()-700_000,sendNow:true});await vi.advanceTimersByTimeAsync(0);
 expect(state.scheduled[0].state).toBe('sent');expect(execute).toHaveBeenCalledOnce();
});
test.each([false,true])('reopening keeps cached text only when original composer draft is unchanged (changed %s)',async changed=>{
 await controller.openEditor();await controller.action({type:'scheduleUpdate',nonce:controller.runtime.editor!.nonce,text:'Edited in schedule',due:Date.now()+3600_000});
 controller.chatWid='999999@c.us';controller.closeEditor();expect(draft).not.toHaveBeenCalled();
 execute.mockResolvedValueOnce({destination,fingerprint:'scheduled-local-v1|1.2.3',draft:changed?'New composer draft':'Original draft'});await controller.openEditor();
 expect(controller.runtime.editor!.text).toBe(changed?'New composer draft':'Edited in schedule');
});
test('undo retains the durable job and attachment when restoring the composer fails',async()=>{
 await controller.openEditor();await controller.attach(Uint8Array.of(1),'saved.txt','text/plain',controller.runtime.editor!.nonce);
 await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Recover me',due:Date.now()+3600_000});const job=state.scheduled[0];snapshot.draft='';draft.mockRejectedValueOnce(new Error('The draft changed'));
 await expect(controller.action({type:'scheduleJob',id:job.id,operation:'undo'})).rejects.toThrow('draft changed');
 expect(state.scheduled).toEqual([job]);expect(controller.runtime.notice?.id).toBe(job.id);expect(await readdir(controller.files.directory)).toContain(`${job.file!.id}-${job.file!.hash}`);
});
test('undo removes the job only after composer restoration and keeps the attachment recoverable',async()=>{
 await controller.openEditor();await controller.attach(Uint8Array.of(1),'saved.txt','text/plain',controller.runtime.editor!.nonce);
 await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Restored',due:Date.now()+3600_000});const job=state.scheduled[0];snapshot.draft='';let restore!:()=>void;draft.mockImplementationOnce(()=>new Promise<void>(resolve=>{restore=resolve;}));
 const undo=controller.action({type:'scheduleJob',id:job.id,operation:'undo'});expect(state.scheduled).toEqual([job]);restore();await undo;expect(state.scheduled).toHaveLength(0);
 execute.mockResolvedValueOnce({destination,fingerprint:job.fingerprint,draft:'Restored'});await controller.openEditor();expect(controller.runtime.editor).toMatchObject({text:'Restored',file:job.file});
});
test.each([false,true])('attachment replacement retains the previous copy only on a durability warning (%s)',async warning=>{
 await controller.openEditor();await controller.attach(Uint8Array.of(1),'old.txt','text/plain',controller.runtime.editor!.nonce);
 await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Saved',due:Date.now()+3600_000});const job=state.scheduled[0],oldName=`${job.file!.id}-${job.file!.hash}`;
 await controller.openEditor(job.id);await controller.attach(Uint8Array.of(2),'new.txt','text/plain',controller.runtime.editor!.nonce);durabilityWarning=warning;
 await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Edited',due:Date.now()+3600_000});expect(state.scheduled[0].file?.name).toBe('new.txt');
 await expect.poll(async()=> (await readdir(controller.files.directory)).includes(oldName)).toBe(warning);
 // The next startup can collect the old copy using the manifest it actually loaded.
 await controller.files.collect(state.scheduled.flatMap(j=>j.file?[j.file]:[]));expect(await readdir(controller.files.directory)).not.toContain(oldName);
});
test('text-only retry retains the previous attachment when its manifest has a durability warning',async()=>{
 vi.useFakeTimers();await controller.openEditor();await controller.attach(Uint8Array.of(1),'old.txt','text/plain',controller.runtime.editor!.nonce);
 await controller.action({type:'scheduleSave',nonce:controller.runtime.editor!.nonce,text:'Saved',due:Date.now()+3600_000});const job=state.scheduled[0];durabilityWarning=true;
 await controller.action({type:'scheduleJob',id:job.id,operation:'text-only'});expect(state.scheduled[0].file).toBeUndefined();expect(await readdir(controller.files.directory)).toContain(`${job.file!.id}-${job.file!.hash}`);
});
test('same-name null-ID chat transitions clear the old list, close the editor panel and resolve the new WID',async()=>{
 snapshot.conversationOpen=true;await controller.observe();await controller.openEditor();expect(controller.chatWid).toBe(destination.wid);
 snapshot.conversationOpen=false;await controller.observe();expect(controller.chatWid).toBeUndefined();expect(controller.runtime.editor).toBeUndefined();expect(panel).toBeNull();
 snapshot.conversationOpen=true;execute.mockResolvedValueOnce({destination:{...destination,wid:'999999@c.us'},fingerprint:'scheduled-local-v1|1.2.3',draft:''});await controller.observe();expect(controller.chatWid).toBe('999999@c.us');
});
test('a same-name chat transition during resolution rejects the stale result and resolves again',async()=>{
 snapshot.conversationOpen=true;let resolve!:(value:unknown)=>void;execute.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));const pending=controller.observe();
 snapshot.conversationOpen=false;await controller.observe();snapshot.conversationOpen=true;await controller.observe();
 execute.mockResolvedValueOnce({destination:{...destination,wid:'999999@c.us'},fingerprint:'scheduled-local-v1|1.2.3',draft:''});resolve({destination,fingerprint:'scheduled-local-v1|1.2.3',draft:''});await pending;
 await expect.poll(()=>controller.chatWid).toBe('999999@c.us');expect(execute).toHaveBeenCalledTimes(2);
});
