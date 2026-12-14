import React, { useEffect, useRef, useState } from 'react';
import type { Status } from '../shared/model';
import { SCHEDULE_FILE_MAX, SCHEDULE_MAX, SCHEDULE_MIN, scheduleTimeError, type ScheduledJob } from '../shared/scheduled-message';
import type { Act } from './index';
import { InputShield } from './shield';
import { MicIcon, VoiceCard, VoicePlayer, voiceTime, type VoiceCardHandle } from './voice';
import { scheduledRoute, unavailableNative, type NativeListJob } from '../shared/native-scheduled';
import { nativeLabel } from '../shared/schedule-labels';
import { BackIcon } from './icons';
const format = (due: number) => new Date(due).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const dateValue = (date: Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
const timeValue = (date: Date) => `${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`;
const attention = (j: ScheduledJob) => ['missed','failed','unknown'].includes(j.state);
export function RouteIcon({route}:{route:'native'|'local'|'cloud'}){return <svg className='schedule-route-icon' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.7' aria-hidden='true'>{route==='cloud'?<path d='M6 18a5 5 0 0 1-.6-10 7 7 0 0 1 13.3 1.3A4.5 4.5 0 0 1 18 18H6Zm3-6 2 2 4-4'/>:route==='native'?<><circle cx='12' cy='12' r='9'/><path d='M12 7v5l3 2'/></>:<><rect x='3' y='4' width='18' height='13' rx='2'/><path d='M8 21h8m-4-4v4'/></>}</svg>;}
export function ScheduleNotice({ accept, cancel, status, act }: { accept(): void; cancel(): void; status: Status; act: Act }) {
  return <div className="schedule-notice" role="dialog" aria-label="Scheduled messages"><h1>Scheduled messages</h1><p>{status.schedule?.nativeAvailability?.account===true?nativeLabel('notice'):'Companion sends them from this computer, so it must be on with Companion running (it can stay in the tray).'}</p><p>This is unofficial automation of WhatsApp Web. WhatsApp updates can break it, and WhatsApp may restrict unofficial clients.</p>{!status.schedule?.startAtLogin&&<label className="toggle"><span>Start at login</span><input type="checkbox" aria-label="Start at login" checked={status.schedule?.startAtLogin??false} onChange={event=>void act({type:'scheduleLogin',enabled:event.target.checked})}/></label>}<div className="schedule-actions"><button onClick={cancel}>Cancel</button><button className="primary" onClick={accept}>Turn on</button></div></div>;
}
export function ScheduledSetting({ status, act }: { status: Status; act: Act }) {
  const [confirm, setConfirm] = useState<'on' | 'off'>();
  const pending = status.state.scheduled.filter(j => j.route==='local'&&j.state !== 'sent').length;
  const nativePending=status.schedule?.nativeJobs?.filter(j=>j.state==='pending'&&Boolean(j.native?.msgId)&&j.native?.settled===true).length??0;
  return <><label className="toggle"><span>Scheduled messages</span><input type="checkbox" aria-label="Scheduled messages" checked={status.state.global.scheduledSend} onChange={e => {
    if (e.target.checked && !status.state.global.scheduledNoticeSeen) setConfirm('on');
    else if (!e.target.checked && (pending||nativePending)) setConfirm('off');
    else void act({ type: 'scheduleEnable', enabled: e.target.checked });
  }}/></label>{status.state.global.scheduledDisabledReason && <p className="hint">Paused: {status.state.global.scheduledDisabledReason}</p>}
  {confirm === 'on' && <ScheduleNotice status={status} act={act} cancel={() => setConfirm(undefined)} accept={() => { void act({ type: 'scheduleEnable', enabled: true }); setConfirm(undefined); }}/>}
  {confirm === 'off' && <div role="alert"><p>{nativePending?nativeLabel('turnOff').replace('{local}',String(pending)).replace('{native}',String(nativePending)):`Turn off? ${pending} scheduled messages won’t be sent until you turn it back on.`}</p><div className="schedule-actions"><button onClick={() => setConfirm(undefined)}>Keep on</button><button onClick={() => { void act({ type: 'scheduleEnable', enabled: false }); setConfirm(undefined); }}>Turn off</button></div></div>}</>;
}
export function ScheduleEditor({ status, act }: { status: Status; act: Act }) {
  const e = status.schedule!.editor!;
  const [text, setText] = useState(e.text), [date, setDate] = useState(dateValue(new Date(e.due ?? Date.now()+3600_000))), [time, setTime] = useState(timeValue(new Date(e.due ?? Date.now()+3600_000)));
  const [now, setNow] = useState(Date.now()), [error, setError] = useState(''), [busy, setBusy] = useState(false), [discard, setDiscard] = useState(false),[deleteConfirm,setDeleteConfirm]=useState(false);
  const nativeBusy=Boolean(e.busy);
  const locked=busy||nativeBusy;
  const deleteKeep=useRef<HTMLButtonElement>(null);
  const editorPanel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const panel = editorPanel.current;
    if (panel && e.nativeError && !locked) panel.scrollTop = panel.scrollHeight;
  },[e.nativeError, locked]);
  const voiceCard=useRef<VoiceCardHandle>(null),keepButton=useRef<HTMLButtonElement>(null);
  const [voiceDuration,setVoiceDuration]=useState(e.voice?.duration??e.file?.duration??0);
  const isVoice=Boolean(e.voice||e.file?.kind==='voice');
  const timeInput = useRef<HTMLInputElement>(null), fileInput = useRef<HTMLInputElement>(null);
  const due = new Date(`${date}T${time}`).getTime(), initial = useRef({ text: e.text, date, time, file: e.file?.id });
  const changed = Boolean(e.voice) || text !== initial.current.text || e.file?.id !== initial.current.file || date !== initial.current.date || time !== initial.current.time;
  const update = (nextText = text, nextDate = date, nextTime = time) => {
    setText(nextText); setDate(nextDate); setTime(nextTime);
    const nextDue = new Date(`${nextDate}T${nextTime}`).getTime();
    void act({ type:'scheduleUpdate', nonce:e.nonce, text:nextText, due:Number.isFinite(nextDue) ? nextDue : undefined });
  };
  const close = async () => { if(busy||e.busy)return;if(deleteConfirm){setDeleteConfirm(false);return;} if(discard){setDiscard(false);return;} if(isVoice){await voiceCard.current?.pause();if(voiceDuration>0||e.file){setDiscard(true);return;}} if (e.jobId && changed) setDiscard(true); else void act({ type: 'scheduleClose', text, due: Number.isFinite(due) ? due : undefined }); };
  useEffect(()=>{if(discard)keepButton.current?.focus();},[discard]);
  useEffect(()=>{if(deleteConfirm)deleteKeep.current?.focus();},[deleteConfirm]);
  useEffect(() => { timeInput.current?.focus(); const timer = setInterval(()=>setNow(Date.now()),1000); return ()=>clearInterval(timer); }, []);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); void close(); } else if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();document.querySelector<HTMLButtonElement>('.schedule-actions .primary')?.click();} };
    document.addEventListener('keydown', handle, true); return ()=>document.removeEventListener('keydown',handle,true);
  });
  const attach = async (files: FileList | File[]) => {
    if(locked)return;
    if (files.length !== 1 || files[0].size > SCHEDULE_FILE_MAX || files[0].size < 1) { setError('Choose one file up to 100 MB.'); return; }
    setBusy(true); setError('');
    try { const result = await window.companion.scheduleFile(files[0], e.nonce); if (!result.ok) setError(result.error ?? 'Couldn’t copy this file.'); } catch { setError('Couldn’t copy this file.'); } finally { setBusy(false); }
  };
  const choose = (target: Date) => update(text, dateValue(target), timeValue(target));
  const tonight = new Date(now); tonight.setHours(20,0,0,0);
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate()+1); tomorrow.setHours(9,0,0,0);
  const monday = new Date(now); monday.setDate(monday.getDate()+((8-monday.getDay())%7 || 7)); monday.setHours(9,0,0,0);
  const choices: [string,Date][] = [['In 1 hour',new Date(now+3600_000)], ...(tonight.getTime()-now >= SCHEDULE_MIN ? [['Tonight 20:00',tonight] as [string,Date]] : []), ['Tomorrow 09:00',tomorrow], ...(tomorrow.getDay() !== 1 ? [['Mon 09:00',monday] as [string,Date]] : [])];
  const validation = scheduleTimeError(due,now), zone = new Intl.DateTimeFormat(undefined,{timeZoneName:'shortOffset'}).formatToParts(new Date(due || now)).find(p=>p.type==='timeZoneName')?.value;
  const replacing=status.schedule?.nativeJobs?.find(j=>j.id===(e.jobId??e.nativeIntentId));
  const hasNativeCopy=Boolean(replacing?.nativeKind&&replacing.native?.msgId&&['pending','failed'].includes(replacing.state));
  const route=scheduledRoute(isVoice?{kind:'voice'}:e.file,Number.isFinite(due)?due:undefined,{...(status.schedule?.nativeAvailability??unavailableNative()),count:Math.max(0,(status.schedule?.nativeAvailability?.count??0)-(hasNativeCopy?1:0))},now);
  const nativeRoute=route.route==='native'&&!e.nativeRefused;
  // Bind the click to the preview. Main rechecks before replacing any scheduled copy.
  const save=async(requireNative=nativeRoute)=>{setBusy(true);if(isVoice)await voiceCard.current?.pause();try{await act({type:'scheduleSave',nonce:e.nonce,text,due,requireNative},result=>setError(result.error??''));}finally{setBusy(false);}};
  if(e.deliveredAt||e.originalSent)return <section className='schedule-editor' role='dialog' aria-label='Edit scheduled message'><p role='alert'>{e.deliveredAt?nativeLabel('delivered').replace('{time}',new Date(e.deliveredAt).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'})):nativeLabel('originalSent')}</p><button onClick={()=>void act({type:'scheduleClose'})}>Close</button></section>;
  if (!status.state.global.scheduledSend && status.state.global.scheduledNoticeSeen) return <div className="schedule-notice" role="dialog" aria-label="Scheduled messages"><h1>Scheduled messages</h1><p>Scheduled messages are paused.</p><div className="schedule-actions"><button onClick={()=>void act({type:'scheduleClose',text,due:Number.isFinite(due) ? due : undefined})}>Cancel</button><button className="primary" onClick={()=>void act({type:'scheduleEnable',enabled:true})}>Turn on</button></div></div>;
  if (!status.state.global.scheduledSend) return <ScheduleNotice status={status} act={act} cancel={()=>void act({type:'scheduleClose',text,due:Number.isFinite(due) ? due : undefined})} accept={()=>void act({type:'scheduleEnable',enabled:true})}/>;
  return <section ref={editorPanel} className={`schedule-editor ${e.jobId ? 'saved' : ''}`} role="dialog" aria-label={isVoice?e.jobId?'Edit scheduled voice message':'Schedule voice message':e.jobId ? 'Edit scheduled message' : 'Schedule message'} onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();void attach(event.dataTransfer.files);}} onPaste={event=>{if(event.clipboardData.files.length){event.preventDefault();void attach(event.clipboardData.files);}}}>
    <div className="schedule-editor-heading">{e.jobId && <button aria-label="Back" disabled={locked} onClick={close}><BackIcon/></button>}<h1>{isVoice?e.jobId?'Edit scheduled voice message':'Schedule voice message':e.jobId ? 'Edit scheduled message' : 'Schedule message'}</h1>{e.jobId&&e.native&&<button aria-label='Delete scheduled message' disabled={locked||!status.schedule?.connected} onClick={()=>setDeleteConfirm(true)}><svg width='20' height='20' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.7'><path d='M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'/></svg></button>}{!e.jobId && <button aria-label="Close" disabled={locked} onClick={close}>×</button>}</div>{e.jobId && <p className="hint">{e.destination.title}</p>}
    <fieldset className="schedule-inputs" disabled={locked}>
    {isVoice?<VoiceCard ref={voiceCard} editor={e} act={act} voiceInput={status.schedule?.voiceInput} onBusy={setBusy} onDuration={setVoiceDuration}/>:<>{e.file && <div className="schedule-file"><span aria-hidden="true">{e.file.kind==='image'?<img className="schedule-thumbnail" src={`companion-scheduled://preview/${e.file.id}`} alt=""/>:e.file.kind==='video'?'▷':'▧'}</span><span>{e.file.name}<small>{(e.file.size/1024/1024).toFixed(1)} MB · {e.file.kind}</small></span><button aria-label="Remove file" disabled={locked} onClick={()=>void act({type:'scheduleFile',remove:true})}>×</button></div>}
    <textarea aria-label={e.file ? 'Add a caption' : 'Message'} placeholder={e.file ? 'Add a caption' : 'Message'} value={text} maxLength={8000} onChange={event=>update(event.target.value)}/>
    <button className="schedule-attach" aria-label="Attach photo, video or document" disabled={locked} onClick={async()=>{setBusy(true);await act({type:'scheduleFile'},result=>setError(result.error??''));setBusy(false);}}>⌁</button>
    <input ref={fileInput} type="file" hidden onChange={event=>{if(event.target.files) void attach(event.target.files);}}/>
    {!e.file&&!text&&<button className='schedule-attach' aria-label='Record voice message' disabled={locked} onClick={()=>void act({type:'scheduleVoice',operation:'start'})}><MicIcon/></button>}
    {busy&&!nativeBusy && <p role="status">Copying…</p>}</>}
    <div className="schedule-chips">{choices.map(([label,target])=><button key={label} aria-pressed={date===dateValue(target)&&time===timeValue(target)} onClick={()=>choose(target)}>{label}</button>)}</div>
    <div className="schedule-fields"><label>Date<input type="date" value={date} min={dateValue(new Date(now))} max={dateValue(new Date(now+SCHEDULE_MAX))} onChange={event=>update(text,event.target.value)}/></label><label>Time<input ref={timeInput} type="time" value={time} onChange={event=>update(text,date,event.target.value)}/></label></div>
    <p className={`schedule-readback ${validation ? 'invalid' : ''}`} role={validation ? 'alert' : undefined}>{validation || `${format(due)} · in ${due-now<3600_000?`${Math.ceil((due-now)/60_000)} min`:`${Math.round((due-now)/3600_000)} h`} · ${zone}`}</p>
    </fieldset>
    <div className={`schedule-route ${nativeRoute?'native':''}`} role='status'><RouteIcon route={nativeRoute?'cloud':'local'}/><div><span><b>{nativeLabel(nativeRoute?'whatsapp':'companion').split(' · ')[0]}</b> · {nativeLabel(nativeRoute?'whatsapp':'companion').split(' · ')[1]}</span>{route.reason&&(!e.nativeRefused||Boolean(e.nativeError))&&<small>{nativeLabel(route.reason)}</small>}</div></div>
    {replacing?.native?.cancelling&&replacing.reason&&<p role="alert" className="invalid">{replacing.reason}</p>}
    {e.nativeError&&<div className='schedule-native-error' role='alert'><b>{nativeLabel('refused')}</b><p>{status.schedule?.nativeAvailability?.count===30?nativeLabel('refusedLimit'):nativeLabel(e.nativeError)}</p>{e.nativeRetry&&<button disabled={locked||Boolean(validation)} onClick={()=>void save(true)}>{nativeLabel('retry')}</button>}</div>}
    {error && <p role="alert" className="invalid">{error}</p>}
    {deleteConfirm?<div role='alert'><p>{nativeLabel('delete')}</p><div className='schedule-actions'><button ref={deleteKeep} onClick={()=>setDeleteConfirm(false)}>Keep</button><button className='danger' disabled={locked} onClick={async()=>{setBusy(true);try{await act({type:'scheduleJob',id:e.jobId!,operation:'discard'},result=>setError(result.error??''));}finally{setBusy(false);}}}>Delete</button></div></div>:discard ? <div role="alert"><p>{isVoice?'Discard this voice message?':'Discard changes?'}</p><div className="schedule-actions"><button ref={keepButton} onClick={()=>setDiscard(false)}>{isVoice?'Keep':'Keep editing'}</button><button onClick={()=>void act({type:'scheduleClose',discard:true})}>Discard</button></div></div> : <div className="schedule-actions"><button disabled={locked} onClick={close}>Cancel</button><button className="primary" disabled={locked || Boolean(validation) || (!text.trim()&&!e.file&&(!isVoice||voiceDuration<1))} onClick={()=>void save()}>{nativeBusy&&<span className='schedule-spinner' aria-hidden='true'/>}{nativeBusy?(e.jobId?nativeLabel('saving'):nativeLabel('scheduling')):e.nativeRefused?nativeLabel('withCompanion'):e.jobId?'Save':'Schedule'}</button></div>}{e.jobId&&!e.native&&<button className="reset-link" disabled={locked || (!text.trim()&&!e.file&&(!isVoice||voiceDuration<1))} onClick={async()=>{setBusy(true);try { if(isVoice)await voiceCard.current?.pause(); await act({type:'scheduleSave',nonce:e.nonce,text,due:Number.isFinite(due)?due:e.due!,sendNow:true},result=>setError(result.error??'')); } finally {setBusy(false);}}}>Send now</button>}
  </section>;
}
function jobLabel(job: ScheduledJob, enabled: boolean) {
  if(job.route==='native'&&job.state==='failed')return job.native?.cancelling&&job.reason?job.reason:nativeLabel('notScheduled');
  if(job.route==='native'&&job.state==='pending')return new Date(job.due).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
  if(job.route==='native'&&job.state==='waiting-whatsapp')return 'Waiting for WhatsApp';
  if (job.state === 'attempting') return 'Sending…';
  if (job.state === 'sent') { if(job.route==='native')return 'Sent'; const late = Math.floor(((job.sentAt ?? job.due)-job.due)/60_000); return late > 0 ? `Sent ${late} min late` : 'Sent'; }
  if (job.state === 'unknown') return 'Not confirmed · check the chat first';
  if (job.state === 'missed') return 'Missed · Companion wasn’t running';
  if (job.state === 'failed') return `Not sent · ${job.reason}`;
  if (!enabled) return 'Paused';
  if (job.state === 'waiting-draft') return 'Waiting: there’s a draft in this chat';
  if (job.state === 'waiting-whatsapp') return 'Waiting for WhatsApp';
  return new Date(job.due).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
}
export function ScheduledList({ status, act }: { status: Status; act: Act }) {
  const [deleting,setDeleting] = useState<string>(), [menu,setMenu] = useState<string>();
  const keep=useRef<HTMLButtonElement>(null);useEffect(()=>{if(deleting)keep.current?.focus();},[deleting]);
  const global = status.panel === 'scheduled';
  const jobs:NativeListJob[] = [...status.state.scheduled.filter(j=>j.route==='local'),...(status.schedule?.nativeJobs??[])].filter(j => global || j.destination.wid === status.schedule?.chatWid).sort((a,b)=>a.due-b.due);
  const sections: [string,NativeListJob[]][] = [['Needs attention',jobs.filter(attention)],['Upcoming',jobs.filter(j=>!attention(j)&&j.state!=='sent')],['Sent',jobs.filter(j=>j.state==='sent'&&(j.sentAt??0)>Date.now()-7*86400_000)]];
  return <><div className="panel-title"><button aria-label="Close panel" onClick={()=>void act({type:'panel',panel:null})}><BackIcon/></button><h1>{global?'Scheduled':'Scheduled messages'}</h1>{(!global||Boolean(status.chat.name))&&<button className="close" aria-label="Schedule message" onClick={()=>void act({type:'scheduleOpen'})}>+</button>}</div><div className={`schedule-list ${global?'global':''}`}>
    {!status.state.global.scheduledSend&&<p className="hint">Scheduled messages are paused.</p>}
    {!status.schedule?.connected&&<p className="hint">{nativeLabel(status.schedule?.loggedOut?'loggedOut':'disconnected')}</p>}
    {!jobs.length&&<div className="empty"><p>No scheduled messages</p><p>{global?'Right-click Send in a chat to schedule a message.':'Right-click Send to schedule a message.'}</p>{!global&&<button className="reset-link" onClick={()=>void act({type:'scheduleOpen'})}>Schedule message</button>}</div>}
    {sections.map(([section,items])=>items.length>0&&<section key={section}><div className="schedule-section"><h2>{section}</h2>{section==='Sent'&&global&&<button onClick={()=>void act({type:'scheduleClear'})}>Clear</button>}</div>{items.map((job,index)=>{
      const day = new Date(job.due).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'}), prev = items[index-1];
      const native=job.route==='native', offline=native&&!status.schedule?.connected, uneditable=offline||native&&job.editable===false;
      const op = (operation:'send'|'discard'|'open'|'copy'|'text-only'|'save-recording'|'retry'|'companion') => void act({type:'scheduleJob',id:job.id,operation});
      return <React.Fragment key={job.id}>{(!prev||new Date(prev.due).toDateString()!==new Date(job.due).toDateString())&&<p className="schedule-day">{day}</p>}<article className={`schedule-bubble ${job.state} ${attention(job)?'needs-attention':''} ${job.file?.kind==='voice'?'voice-bubble':''}`} aria-label={job.file?.kind==='voice'?`Voice message, ${voiceTime(job.file.duration!)}`:undefined} onClick={event=>{if(job.file?.kind==='voice'&&!['attempting','sent'].includes(job.state)&&!(event.target as Element).closest('button,input'))void act({type:'scheduleOpen',id:job.id});}}>
        {global&&<b>{job.destination.title}</b>}
        {job.file?.kind==='voice'?<VoicePlayer file={job.file} disabled={job.state==='sent'}><span className='voice-avatar'><MicIcon/></span></VoicePlayer>:null}
        <button className="schedule-content" disabled={['attempting','sent'].includes(job.state)||uneditable} title={offline?nativeLabel('needsConnection'):uneditable?nativeLabel('phone'):undefined} onClick={()=>void act({type:'scheduleOpen',id:job.id})}>{job.file&&job.file.kind!=='voice'&&<span className="schedule-file-name">▧ {job.file.name}</span>}{native&&!job.file&&job.nativeKind&&job.nativeKind!=='text'&&<span className='schedule-file-name'>{job.nativeKind==='image'?'▧ Photo':'▷ Video'}</span>}<span>{job.text||job.file?.kind==='voice'&&'Voice message'}</span></button>
        <div className="schedule-meta" role="status"><span><span title={native?nativeLabel('whatsappTooltip'):nativeLabel('companionTooltip')}><RouteIcon route={native?'native':'local'}/></span> {job.state==='sent'?'✓✓ ':''}{jobLabel(job,status.state.global.scheduledSend)}</span><button aria-label="Message actions" disabled={job.state==='attempting'} onClick={()=>setMenu(menu===job.id?undefined:job.id)}>⌄</button></div>
        {native&&job.state==='failed'&&<div className='schedule-row-actions'><button disabled={uneditable} title={offline?nativeLabel('needsConnection'):uneditable?nativeLabel('phone'):undefined} onClick={()=>op('retry')}>{nativeLabel('retry')}</button><button disabled={uneditable} title={offline?nativeLabel('needsConnection'):uneditable?nativeLabel('phone'):undefined} onClick={()=>op('companion')}>{nativeLabel('withCompanion')}</button></div>}
        {!native&&attention(job)&&job.reason!=='The recording is missing'&&<div className="schedule-row-actions"><button onClick={()=>op('send')}>{job.state==='unknown'?'Send again':job.state==='failed'?'Try again':'Send now'}</button>{job.state==='missed'&&<button onClick={()=>void act({type:'scheduleOpen',id:job.id})}>Reschedule</button>}{job.reason==='The attached file is missing'&&<><button onClick={()=>void act({type:'scheduleOpen',id:job.id})}>Choose file</button>{job.text.trim()&&<button onClick={()=>op('text-only')}>Send text only</button>}</>}{job.file?.kind==='voice'?<button onClick={()=>op('save-recording')}>Save recording</button>:job.reason==='Couldn’t find this chat'&&<button onClick={()=>op('copy')}>Copy text</button>}</div>}
        {menu===job.id&&<div className="schedule-row-actions">{!['attempting','sent'].includes(job.state)&&job.reason!=='The recording is missing'&&<>{!native&&<button onClick={()=>op('send')}>Send now</button>}<button disabled={uneditable} title={offline?nativeLabel('needsConnection'):uneditable?nativeLabel('phone'):undefined} onClick={()=>void act({type:'scheduleOpen',id:job.id})}>Edit</button></>}{global&&<button onClick={()=>op('open')}>Open chat</button>}<button className="danger" disabled={offline} title={offline?nativeLabel('needsConnection'):undefined} onClick={()=>setDeleting(job.id)}>Delete</button></div>}
        {deleting===job.id&&<div role="alert"><p>{native?nativeLabel('delete'):'Delete this scheduled message?'}</p><div className="schedule-actions"><button ref={keep} onClick={()=>setDeleting(undefined)}>Keep</button><button className="danger" disabled={offline} onClick={()=>op('discard')}>Delete</button></div></div>}
      </article></React.Fragment>;
    })}</section>)}
  </div></>;
}
export function ScheduleOverlay({ status, act }: { status?: Status; act: Act }) {
  const [now,setNow] = useState(Date.now());
  const runtime = status?.schedule;
  useEffect(()=>{if(!runtime?.countdown&&!runtime?.notice)return; const timer=setInterval(()=>setNow(Date.now()),200);return()=>clearInterval(timer);},[runtime?.countdown,runtime?.notice]);
  if(runtime?.sending?.image)return <InputShield leaving={false} label={`Sending scheduled message to ${runtime.sending.title}`} shield={{nonce:'scheduled',image:runtime.sending.image,bounds:{x:0,y:0,width:innerWidth,height:innerHeight},panel:{x:0,y:0,width:innerWidth,height:innerHeight}}}/>;
  if(runtime?.sending)return <div className="schedule-shield" role="status"><span className="schedule-spinner"/>Sending scheduled message to {runtime.sending.title}</div>;
  if(runtime?.countdown)return <div className="schedule-toast" role="alert"><span>◷ Sending a scheduled message to {runtime.countdown.title} in {Math.max(0,Math.ceil((runtime.countdown.until-now)/1000))} s</span><button onClick={()=>void act({type:'scheduleNotNow'})}>Not now</button></div>;
  if(runtime?.notice&&now<runtime.notice.until)return <div className="schedule-toast" role="status"><span>{runtime.notice.text}</span><button onClick={()=>void act({type:'scheduleJob',id:runtime.notice!.id,operation:'undo'})}>Undo</button></div>;
  return null;
}
