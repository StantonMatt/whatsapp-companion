import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceRecorder, type RecordingView } from '../src/ui/voice-recorder';
let stopTrack:ReturnType<typeof vi.fn>,track:any,recorder:any,views:RecordingView[],getUserMedia:ReturnType<typeof vi.fn>;
class FakeRecorder extends EventTarget {
 state='inactive';ondataavailable?: (event:any)=>void;onerror?:()=>void;
 constructor(){super();recorder=this;}
 start(){this.state='recording';}
 stop(){this.state='inactive';queueMicrotask(()=>{this.ondataavailable?.({data:new Blob(['encoded'])});this.dispatchEvent(new Event('stop'));});}
}
const api={voiceRecording:vi.fn(async(request:any)=>({ok:true,segment:request.phase==='segment'?'segment':undefined})),voiceChunk:vi.fn(async()=>({ok:true}))};
beforeEach(()=>{
 vi.useFakeTimers();views=[];stopTrack=vi.fn();track={stop:stopTrack,label:'Fake microphone',onended:undefined};getUserMedia=vi.fn(async()=>({getTracks:()=>[track],getAudioTracks:()=>[track]}));
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia}});vi.stubGlobal('MediaRecorder',FakeRecorder);vi.stubGlobal('AudioContext',class {resume=async()=>{};close=vi.fn(async()=>{});createMediaStreamSource(){return{connect:()=>{}};}createAnalyser(){return{fftSize:2048,getFloatTimeDomainData:(s:Float32Array)=>s.fill(.2)};}});api.voiceRecording.mockClear();api.voiceChunk.mockClear();api.voiceChunk.mockResolvedValue({ok:true});
});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
test('pause releases the mic immediately, drains chunks and finalizes exactly once',async()=>{
 const capture=new VoiceRecorder(api,'draft',0,v=>views.push(v));await capture.start();await vi.advanceTimersByTimeAsync(2500);const stopped=capture.stop();expect(stopTrack).toHaveBeenCalledOnce();await stopped;await capture.stop();
 expect(api.voiceChunk).toHaveBeenCalledOnce();expect(api.voiceRecording.mock.calls.map(c=>c[0].phase)).toEqual(['segment','finish']);expect(views.at(-1)).toMatchObject({recording:false,duration:2.5,device:'Fake microphone'});
 expect(getUserMedia).toHaveBeenCalledWith({audio:{channelCount:1,sampleRate:48000},video:false});
});
test('15 minutes auto-pauses and releases the mic',async()=>{const capture=new VoiceRecorder(api,'draft',899,v=>views.push(v));await capture.start();await vi.advanceTimersByTimeAsync(1200);expect(stopTrack).toHaveBeenCalledOnce();expect(views.at(-1)).toMatchObject({recording:false,duration:900});});
test('disconnect preserves recorded chunks and presents a paused recording',async()=>{const capture=new VoiceRecorder(api,'draft',0,v=>views.push(v));await capture.start();await vi.advanceTimersByTimeAsync(2000);track.onended();await capture.stop();expect(api.voiceChunk).toHaveBeenCalledOnce();expect(views.at(-1)).toMatchObject({recording:false,error:'Microphone disconnected. Recording paused.'});});
test('an unmounted recorder releases a microphone whose permission resolves later',async()=>{let release!:(value:any)=>void;getUserMedia.mockReturnValue(new Promise(r=>{release=r;}));const capture=new VoiceRecorder(api,'draft',0,v=>views.push(v));const starting=capture.start();await capture.stop();release({getTracks:()=>[track],getAudioTracks:()=>[track]});await starting;expect(stopTrack).toHaveBeenCalledOnce();expect(api.voiceRecording.mock.calls.some(c=>c[0].phase==='segment')).toBe(false);});
test('permission failure shows a retryable error and never requests remote capture',async()=>{getUserMedia.mockRejectedValue(new DOMException('denied','NotAllowedError'));const capture=new VoiceRecorder(api,'draft',0,v=>views.push(v));await capture.start();expect(views.at(-1)).toMatchObject({recording:false,error:'Can’t use the microphone'});expect(api.voiceChunk).not.toHaveBeenCalled();});
