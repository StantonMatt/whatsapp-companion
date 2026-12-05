import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { initialState, stateSchema, actionSchema, type State } from '../src/shared/model';
import { ScheduledQueue } from '../src/main/scheduled-queue';
import { SCHEDULE_MIN, SCHEDULE_MAX, scheduleTimeError, type ScheduledJob, type ScheduleResult } from '../src/shared/scheduled-message';
let now = Date.UTC(2026,11,5,12);
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);});
afterEach(()=>vi.useRealTimers());
const job = (due = Date.now()): ScheduledJob => ({ id:randomUUID(),route:'local',destination:{wid:'123456@c.us',title:'Alex',kind:'direct'},text:'Hello',due,createdAt:Date.now(),state:'pending',fingerprint:'scheduled-local-v1|1.2.3' });
function harness(options: {active?:boolean;ready?:boolean;composing?:boolean;result?:ScheduleResult;durable?:boolean}={}) {
  let state = initialState(); state.global.scheduledSend = true;
  const send = vi.fn<(job:ScheduledJob)=>Promise<ScheduleResult>>(async()=>options.result??{outcome:'confirmed',code:'Sent'} as ScheduleResult);
  const update = vi.fn((change: (state: State)=>void)=>{const next=structuredClone(state);change(next);state=stateSchema.parse(next);});
  const queue = new ScheduledQueue({read:()=>state,update,durable:()=>options.durable!==false,ready:()=>options.ready!==false,active:()=>options.active===true,composing:()=>options.composing===true,blocked:()=>false,send,publish:vi.fn(),removeFile:vi.fn()});
  return {queue,send,update,get state(){return state;},add(j:ScheduledJob){state.scheduled.push(j);}};
}
test('commits attempting before dispatch and confirms once',async()=>{
  const h=harness();h.add(job());h.send.mockImplementationOnce(async()=>{expect(h.state.scheduled[0].state).toBe('attempting');expect(h.state.scheduled[0].attemptId).toBeTruthy();return {outcome:'confirmed',code:'Sent'};});h.queue.start();await vi.advanceTimersByTimeAsync(60_000);expect(h.send).toHaveBeenCalledTimes(1);expect(h.state.scheduled[0].state).toBe('sent');h.queue.close();
});
test.each([0,9*60_000,10*60_000])('sends at due or within grace %i',async late=>{const h=harness();h.add(job(Date.now()-late));h.queue.start();await vi.advanceTimersByTimeAsync(0);expect(h.send).toHaveBeenCalledTimes(1);h.queue.close();});
test('more than ten minutes late is missed even when disabled',async()=>{const h=harness();h.state.global.scheduledSend=false;h.add(job(Date.now()-600_001));h.queue.start();await vi.advanceTimersByTimeAsync(0);expect(h.state.scheduled[0].state).toBe('missed');expect(h.send).not.toHaveBeenCalled();h.queue.close();});
test('resume re-evaluates wall clock rather than elapsed timer',async()=>{const h=harness();h.add(job(Date.now()+60_000));h.queue.start();await vi.advanceTimersByTimeAsync(0);vi.setSystemTime(Date.now()+120_000);h.queue.wake();await vi.advanceTimersByTimeAsync(0);expect(h.send).toHaveBeenCalledOnce();h.queue.close();});
test('attempting is unknown on restart and never automatically retried',async()=>{const h=harness();h.add({...job(),state:'attempting',attemptId:randomUUID(),attemptedAt:Date.now()});h.queue.start();await vi.advanceTimersByTimeAsync(1000_000);expect(h.state.scheduled[0].state).toBe('unknown');expect(h.send).not.toHaveBeenCalled();h.queue.close();});
test('unknown result remains unknown without retry',async()=>{const h=harness({result:{outcome:'unknown',code:'Not confirmed'}});h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(600_000);expect(h.send).toHaveBeenCalledOnce();expect(h.state.scheduled[0].state).toBe('unknown');h.queue.close();});
test('focused active window counts down and Not now postpones five minutes',async()=>{const h=harness({active:true});h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(0);expect(h.queue.runtime.countdown).toBeTruthy();await vi.advanceTimersByTimeAsync(9999);expect(h.send).not.toHaveBeenCalled();h.queue.postpone();await vi.advanceTimersByTimeAsync(1000);expect(h.send).not.toHaveBeenCalled();expect(h.state.scheduled[0].due).toBe(now+9999+300_000);h.queue.close();});
test('active countdown sends only after ten seconds and composition waits',async()=>{const opts={active:true,composing:true};const h=harness(opts);h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(12_000);expect(h.send).not.toHaveBeenCalled();opts.composing=false;h.queue.wake();await vi.advanceTimersByTimeAsync(9999);expect(h.send).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(1);expect(h.send).toHaveBeenCalledOnce();h.queue.close();});
test('editor holds a job and overdue requires rescheduling',async()=>{const h=harness();const j=job();h.add(j);h.queue.hold(j.id,true);h.queue.start();await vi.advanceTimersByTimeAsync(700_000);expect(h.send).not.toHaveBeenCalled();expect(()=>h.queue.save(j,true)).toThrow('10 minutes');h.queue.hold(j.id,false);await vi.advanceTimersByTimeAsync(0);expect(h.state.scheduled[0].state).toBe('missed');h.queue.close();});
test('draft and WhatsApp waits expire without sending late',async()=>{const h=harness({ready:false});h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(0);expect(h.state.scheduled[0].state).toBe('waiting-whatsapp');await vi.advanceTimersByTimeAsync(660_000);expect(h.state.scheduled[0].state).toBe('failed');expect(h.send).not.toHaveBeenCalled();h.queue.close();});
test('draft outcome waits and later expires without touching draft',async()=>{const h=harness({result:{outcome:'not-sent',code:'draft'}});h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(0);expect(h.state.scheduled[0].state).toBe('waiting-draft');await vi.advanceTimersByTimeAsync(660_000);expect(h.state.scheduled[0]).toMatchObject({state:'failed',reason:'There was a draft in this chat'});h.queue.close();});
test('one in flight and at least thirty seconds between attempts',async()=>{const h=harness();h.add(job());h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(29_999);expect(h.send).toHaveBeenCalledOnce();await vi.advanceTimersByTimeAsync(1);expect(h.send).toHaveBeenCalledTimes(2);h.queue.close();});
test.each(['hour','day'])('%s rate limit survives deletion of sent history',async unit=>{const h=harness();h.state.scheduledAttempts=Array.from({length:unit==='hour'?10:30},(_,i)=>Date.now()-(unit==='hour'?60_000:3600_000)-i*1000);h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(30_000);expect(h.send).not.toHaveBeenCalled();h.queue.close();});
test('fatal module error disables and runtime latch survives persistence failure',async()=>{const h=harness({result:{outcome:'not-sent',code:'whatsapp-changed',fatal:true}});h.add(job());h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(60_000);expect(h.state.global.scheduledSend).toBe(false);expect(h.send).toHaveBeenCalledOnce();h.state.global.scheduledSend=true;expect(h.queue.enabled()).toBe(false);h.queue.close();});
test('durable write failure prevents any page dispatch',async()=>{const h=harness();h.add(job());h.update.mockImplementation(()=>{throw new Error('disk full');});h.queue.wake();await vi.advanceTimersByTimeAsync(0);expect(h.send).not.toHaveBeenCalled();expect(h.queue.enabled()).toBe(false);h.queue.close();});
test('time boundaries and strict schema reject invalid recipients and unbounded queues',()=>{expect(scheduleTimeError(now+SCHEDULE_MIN,now)).toBe('');expect(scheduleTimeError(now+SCHEDULE_MIN-1,now)).toBeTruthy();expect(scheduleTimeError(now+SCHEDULE_MAX+1,now)).toBeTruthy();const state=initialState();expect(state.global.scheduledSend).toBe(false);expect(stateSchema.safeParse({...state,scheduled:[{...job(),destination:{wid:'local:abc',title:'Alex',kind:'direct'}}]}).success).toBe(false);expect(stateSchema.safeParse({...state,scheduled:Array.from({length:201},()=>job())}).success).toBe(false);expect(actionSchema.safeParse({type:'preferences',scope:'global',patch:{scheduledSend:true}}).success).toBe(false);});

test('a kill-switch persistence failure still projects off and its reason to controls',()=>{const h=harness();h.update.mockImplementation(()=>{throw new Error('disk full');});expect(()=>h.queue.disable('whatsapp-changed')).toThrow();expect(h.state.global.scheduledSend).toBe(true);expect(h.queue.project(h.state).global).toMatchObject({scheduledSend:false,scheduledDisabledReason:'whatsapp-changed'});expect(h.queue.enabled()).toBe(false);h.queue.close();});

test('a directory-sync durability warning latches scheduling off before dispatch',async()=>{
 const h=harness({durable:false});h.add(job());h.queue.start();await vi.advanceTimersByTimeAsync(0);
 expect(h.state.scheduled[0].state).toBe('attempting');expect(h.send).not.toHaveBeenCalled();expect(h.queue.enabled()).toBe(false);expect(h.queue.runtime.disabledReason).toContain('durably');h.queue.close();
});
test('a draft-blocked chat yields to another due chat without consuming the send budget or extending grace',async()=>{
 const h=harness();const blocked=job(Date.now()-590_000),other={...job(Date.now()-580_000),destination:{wid:'999999@c.us',title:'Other',kind:'direct' as const}};h.add(blocked);h.add(other);
 h.send.mockImplementation(async j=>j.id===blocked.id?{outcome:'not-sent',code:'draft'}:{outcome:'confirmed',code:'Sent'});
 h.queue.start();await vi.advanceTimersByTimeAsync(1000);
 expect(h.state.scheduled[0]).toMatchObject({state:'waiting-draft',due:blocked.due,waitUntil:blocked.due+600_000});expect(h.state.scheduled[1].state).toBe('sent');expect(h.state.scheduledAttempts).toHaveLength(1);
 await vi.advanceTimersByTimeAsync(10_000);expect(h.state.scheduled[0].state).toBe('failed');expect(h.send).toHaveBeenCalledTimes(2);h.queue.close();
});

test('an explicit Send now clears the draft retry deferral',async()=>{
 const h=harness();const j=job();h.add(j);h.send.mockResolvedValueOnce({outcome:'not-sent',code:'draft'});h.queue.start();await vi.advanceTimersByTimeAsync(0);
 expect(h.state.scheduled[0].state).toBe('waiting-draft');h.queue.sendNow(j.id);await vi.advanceTimersByTimeAsync(0);expect(h.send).toHaveBeenCalledTimes(2);expect(h.state.scheduled[0].state).toBe('sent');h.queue.close();
});
test('voice jobs preserve PTT metadata and follow composition, crash and rate rules',async()=>{
 const opts={composing:true},h=harness(opts),j={...job(),text:'',file:{id:randomUUID(),hash:'a'.repeat(64),name:'Voice message.ogg',mime:'audio/ogg; codecs=opus',size:100,kind:'voice' as const,duration:30,waveform:Array(64).fill(50)}};h.add(j);h.queue.start();await vi.advanceTimersByTimeAsync(5000);expect(h.send).not.toHaveBeenCalled();opts.composing=false;h.queue.wake();await vi.advanceTimersByTimeAsync(0);expect(h.send).toHaveBeenCalledWith(expect.objectContaining({file:j.file,state:'attempting'}));expect(h.state.scheduled[0].state).toBe('sent');h.queue.close();
});
