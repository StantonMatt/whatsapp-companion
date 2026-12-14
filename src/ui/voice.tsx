import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ScheduleEditor, ScheduledFile } from '../shared/scheduled-message';
import { VoiceRecorder, type RecordingView } from './voice-recorder';
import { TrashIcon } from './icons';
import type { Act } from './index';
export const voiceTime=(seconds:number)=>`${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;
export function MicIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v7a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.93V22h2v-3.07A7 7 0 0 0 19 12Z"/></svg>; }
function Wave({values,position=0}:{values:number[];position?:number}) { return <span className="voice-wave" aria-hidden="true">{(values.length?values:Array(64).fill(0)).map((v,i)=><i key={i} className={i/values.length<position?'played':''} style={{height:`${Math.max(3,v/100*28)}px`}}/>)}</span>; }
let playing: HTMLAudioElement | undefined;
export function VoicePlayer({file,disabled=false,children,focus=false}:{file:ScheduledFile;disabled?:boolean;children?:React.ReactNode;focus?:boolean}) {
  const audio=useRef<HTMLAudioElement>(null),[active,setActive]=useState(false),[at,setAt]=useState(0),[error,setError]=useState('');
  useEffect(()=>{const element=audio.current;if(focus)element?.parentElement?.querySelector('button')?.focus();return()=>{element?.pause();if(playing===element)playing=undefined;};},[]);
  const duration=file.duration??0;
  return <div className="voice-player" onClick={event=>event.stopPropagation()}><audio ref={audio} src={disabled?undefined:`companion-scheduled://preview/${file.id}`} preload="metadata" onTimeUpdate={()=>setAt(audio.current?.currentTime??0)} onPlay={()=>setActive(true)} onPause={()=>setActive(false)} onEnded={()=>setActive(false)} onError={()=>setError('The recording is missing')}/><button aria-label={active?'Pause':'Play'} disabled={disabled||Boolean(error)} title={error} onClick={()=>{const a=audio.current!;if(active)a.pause();else{if(playing!==a)playing?.pause();playing=a;void a.play().catch(()=>setError('The recording is missing'));}}}>{active?'Ⅱ':'▶'}</button><span className="voice-seek"><Wave values={file.waveform??[]} position={duration?at/duration:0}/><input type="range" aria-label="Seek voice message" min={0} max={duration||900} step="0.1" value={at} disabled={disabled} onChange={event=>{audio.current!.currentTime=Number(event.target.value);setAt(Number(event.target.value));}}/></span><span className="voice-time">{voiceTime(active?at:duration)}</span>{children}</div>;
}
export type VoiceCardHandle = { pause():Promise<void> };
export const VoiceCard=forwardRef<VoiceCardHandle,{editor:ScheduleEditor;act:Act;voiceInput?:string;onBusy(busy:boolean):void;onDuration(seconds:number):void}>(({editor:e,act,voiceInput,onBusy,onDuration},ref)=>{
  const recorder=useRef<VoiceRecorder>(null),mounted=useRef(true),pauseButton=useRef<HTMLButtonElement>(null);
  const [view,setView]=useState<RecordingView>(),[devices,setDevices]=useState<MediaDeviceInfo[]>(),[deviceId,setDeviceId]=useState(voiceInput??''),[working,setWorking]=useState(false);
  const voice=e.voice,recording=Boolean(voice?.recording);
  const pause=async()=>{setWorking(true);onBusy(true);try{await recorder.current?.stop();await act({type:'scheduleVoice',operation:'pause'});}finally{if(mounted.current)setWorking(false);onBusy(false);}};
  useImperativeHandle(ref,()=>({pause}));
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;void recorder.current?.stop();};},[]);
  useEffect(()=>{
    if(!voice?.recording) { void recorder.current?.stop(); return; }
    const capture=new VoiceRecorder(window.companion,voice.id,voice.duration,next=>{if(mounted.current){setView(next);onDuration(next.duration);if(!next.recording)void act({type:'scheduleVoice',operation:'pause'});}});
    recorder.current=capture;setView(undefined);void capture.start(deviceId||undefined).then(()=>pauseButton.current?.focus());
    return()=>{void capture.stop();};
  },[voice?.id,recording,voice?.revision]);
  useEffect(()=>{const hidden=()=>{if(document.hidden)void pause();};document.addEventListener('visibilitychange',hidden);return()=>document.removeEventListener('visibilitychange',hidden);},[]);
  const duration=recording?view?.duration??voice?.duration??0:voice?.duration??e.file?.duration??0;
  return <><div className={`voice-card ${recording?'recording':''}`} role="group" aria-label={recording?'Recording':'Voice message'}>
    {recording?<><button aria-label="Delete recording" disabled={working} onClick={async()=>{await pause();await act({type:'scheduleVoice',operation:'delete'});setView(undefined);}}><TrashIcon/></button><span className="voice-dot"/><span className={`voice-time ${duration>=840?'amber':''}`} role="timer">{voiceTime(duration)}</span><Wave values={view?.waveform??[]}/><button ref={pauseButton} className="voice-red" aria-label="Pause recording" onClick={()=>void pause()}>Ⅱ</button></>:e.file?<><VoicePlayer file={e.file} focus={Boolean(voice)}/>{!voice?<button className="reset-link" onClick={()=>void act({type:'scheduleVoice',operation:'start'})}>Record again</button>:<><button aria-label="Delete recording" disabled={working} onClick={async()=>{await act({type:'scheduleVoice',operation:'delete'});setView(undefined);}}><TrashIcon/></button><button className="voice-red" aria-label="Continue recording" disabled={duration>=900||working} onClick={()=>void act({type:'scheduleVoice',operation:'start'})}><MicIcon/></button></>}</>:<button className="voice-red" disabled={working} onClick={()=>void act({type:'scheduleVoice',operation:'start'})}><MicIcon/>Record</button>}
  </div>{view?.error&&<p className="invalid" role="alert">{view.error}{view.error==='Can’t use the microphone'&&<>. Check that it isn’t blocked or muted in your system settings.</>} <button className="reset-link" onClick={()=>void act({type:'scheduleVoice',operation:'start'})}>Try again</button></p>}
  {recording&&view?.silent&&<p className="voice-warning">No sound from {view.device} <button className="reset-link" onClick={async()=>setDevices((await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput'))}>Change</button></p>}
  {devices&&<select aria-label="Microphone" value={deviceId} onChange={async event=>{const id=event.target.value;await pause();await act({type:'scheduleVoice',operation:'delete'});await act({type:'scheduleVoiceInput',device:id});setDeviceId(id);setDevices(undefined);await act({type:'scheduleVoice',operation:'start'});}}><option value="">System default</option>{devices.map(d=><option key={d.deviceId} value={d.deviceId}>{d.label||'Microphone'}</option>)}</select>}
  {duration>=900&&<p className="hint">Reached the 15-minute limit.</p>}</>;
});
