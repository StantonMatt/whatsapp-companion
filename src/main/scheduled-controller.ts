import { NativeScheduled } from './native-scheduled';
import { scheduledRoute } from '../shared/native-scheduled';
import { scheduleTimeError } from '../shared/scheduled-message';
import { VoiceDrafts, type VoiceDraft } from './voice-drafts';
import { randomUUID } from 'node:crypto';
import { clipboard, dialog, Notification, type BrowserWindow } from 'electron';
import { z } from 'zod';
import type { Action, Panel, Snapshot, State } from '../shared/model';
import { SCHEDULE_GRACE, scheduleDestinationSchema, scheduleResultSchema, type ScheduleEditor, type ScheduleDestination, type ScheduledJob } from '../shared/scheduled-message';
import { readChatTitle } from '../shared/chat-title';
import { ScheduledQueue } from './scheduled-queue';
import { ScheduledFiles } from './scheduled-files';
import { scheduledScript } from './scheduled-page';
import type { Store } from './store';
type Host = {
  store: Store; directory: string; win: BrowserWindow; execute(script: string): Promise<unknown>;
  startAtLogin(): boolean; loggedOut?(): boolean; snapshot(): Snapshot; ready(): boolean; blocked(): boolean; busy(): boolean;
  publish(): void; layout(): void; beforeSend(): void | string | Promise<string | undefined>; panel(): Panel; open(panel: Panel): void;
  draft(expected: string, text: string, destination: ScheduleDestination, fingerprint: string): Promise<void>;
};
const resolvedSchema = z.object({ destination: scheduleDestinationSchema, fingerprint: z.string().max(200), draft: z.string().max(8000) }).strict();
const observationKey = (s: Snapshot) => `${s.conversationOpen}|${s.name}|${s.chatId ?? ''}|${s.settingsId ?? ''}`;
export class ScheduledController {
  readonly native: NativeScheduled;
  private nativeTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  readonly queue: ScheduledQueue;
  readonly files: ScheduledFiles;
  readonly voices: VoiceDrafts;
  private lastActivity = 0;
  private localComposing = false;
  private drafts = new Map<string, { editor: ScheduleEditor; original: string }>();
  private savedDraft?: { id: string; editor: ScheduleEditor; original: string };
  private currentDraft = '';
  private resolving = false;
  chatWid?: string;
  private returnPanel: Panel = null;
  private observed = '';
  private observation = 0;
  constructor(private host: Host) {
    this.files = new ScheduledFiles(host.directory);
    this.voices = new VoiceDrafts(host.directory, this.files, () => host.store.state.scheduled);
    this.queue = new ScheduledQueue({
      durable: () => !host.store.durabilityWarning, read: () => host.store.state, update: change => this.update(change),
      ready: () => host.ready() && !host.busy(), blocked: () => host.blocked(),
      composing: () => host.snapshot().composing || this.localComposing || Boolean(this.queue.runtime.editor?.voice?.recording),
      active: () => host.win.isFocused() && Date.now() - this.lastActivity < 30_000,
      publish: () => { host.layout(); host.publish(); }, removeFile: job => { if (!host.store.durabilityWarning) void this.files.remove(job.file); },
      missed: count => {
        if (host.store.state.desktop.notifications !== 'allowed' || !Notification.isSupported()) return;
        const notification = new Notification({ title: `${count} scheduled message${count === 1 ? '' : 's'} weren’t sent`, body: 'Companion wasn’t running when they were due. Click to review.' });
        notification.on('click', () => { host.win.show(); host.win.focus(); host.open('scheduled'); }); notification.show();
      },
      send: async job => {
        if (host.blocked() || !this.queue.enabled()) return { outcome: 'not-sent', code: 'Paused' };
        if (this.savedDraft?.id === job.id) this.savedDraft = undefined;
        const image = await host.beforeSend();
        if (image && this.queue.runtime.sending) { this.queue.runtime.sending.image = image; host.publish(); }
        if (host.blocked() || !this.queue.enabled()) return { outcome: 'not-sent', code: 'Paused' };
        const expires = job.due + SCHEDULE_GRACE;
        if (Date.now() >= expires) return { outcome: 'not-sent', code: 'expired' };
        const result = await host.execute(scheduledScript({ phase: 'send', nonce: job.attemptId!, deadline: Math.min(Date.now() + 30_000, expires),
          destination: job.destination, fingerprint: job.fingerprint, text: job.text, file: job.file, url: job.file ? this.files.grant(job.file) : undefined }));
        const parsed = scheduleResultSchema.parse(result);
        return parsed.outcome === 'not-sent' && Date.now() >= expires ? { ...parsed, code: 'expired' } : parsed;
      }
    });
    this.native=new NativeScheduled({read:()=>host.store.state,update:change=>this.update(change),durable:()=>!host.store.durabilityWarning,execute:script=>host.execute(script),enabled:()=>this.queue.enabled(),connected:()=>host.ready(),blocked:()=>host.blocked(),publish:()=>{
      const editor=this.queue.runtime.editor;
      if(editor?.jobId&&this.native.originalSent(editor.jobId))editor.originalSent=true;
      host.publish();
    },removeFile:job=>{
      const file=job.file;
      if(!file||host.store.durabilityWarning||this.stored(file))return;
      if(job.native?.cancelling&&(this.queue.runtime.editor?.file?.id===file.id||this.savedDraft?.editor.file?.id===file.id||
        [...this.drafts.values()].some(d=>d.editor.file?.id===file.id)||[...this.voices.drafts.values()].some(d=>d.file?.id===file.id)))return;
      void this.files.remove(file);
    },fatal:()=>this.queue.disable('Scheduled messages paused after an account warning or logout.')});
  }
  private pollNative = async () => {
    if(this.closed)return;
    if(this.host.store.state.global.scheduledSend) {
      await this.native.refresh(this.queue.runtime.editor?.destination);
      const editor=this.queue.runtime.editor;
      const job=editor?.native&&editor.jobId?this.jobs.find(j=>j.id===editor.jobId):undefined;
      if(job?.state==='sent'&&editor){editor.deliveredAt=job.sentAt;this.host.publish();}
    }
    if(!this.closed)this.nativeTimer=setTimeout(this.pollNative,2000);
  };
  // A durable recovery intent (e.g. a timed-out native cancellation) may own the editor's file.
  private stored(file: { id: string }) { return this.host.store.state.scheduled.some(j => j.file?.id === file.id); }
  get jobs() { return [...this.host.store.state.scheduled.filter(j=>j.route==='local'),...this.native.jobs]; }
  private update(change: (state: State) => void) {
    this.host.store.update(change);
    if (!this.host.store.durabilityWarning) void this.voices.collectCompleted().catch(()=>{});
  }
  start() { void this.voices.ready.then(() => this.files.collect([...this.host.store.state.scheduled.filter(j => j.state !== 'sent').flatMap(j => j.file ? [j.file] : []), ...[...this.voices.drafts.values()].flatMap(d => d.file ? [d.file] : [])])).then(() => { this.queue.start(); void this.pollNative(); this.host.publish(); }).catch(() => this.queue.disable('A voice draft or scheduled attachment could not be recovered.')); }
  activity() { this.lastActivity = Date.now(); }
  get runtime() { return { ...structuredClone(this.queue.runtime), chatWid: this.chatWid, connected: this.host.ready() && this.native.availability.connected, loggedOut:this.native.loggedOut||Boolean(this.host.loggedOut?.()), nativeAvailability:structuredClone(this.native.availability), nativeJobs:structuredClone(this.native.jobs), startAtLogin: this.host.startAtLogin(), voiceInput:this.host.store.state.desktop.voiceInput, voiceDrafts: [...this.voices.drafts.values()].map(d=>({wid:d.destination.wid,title:d.destination.title,duration:d.duration})) }; }
  async observe() {
    if (!this.host.store.state.global.scheduledSend && !this.host.store.state.scheduled.length && !this.voices.drafts.size) return;
    const s = this.host.snapshot(), key = observationKey(s);
    if(s.recorderActive&&this.queue.runtime.editor?.voice?.recording) this.pauseVoice();
    if (key !== this.observed) {
      const transition = Boolean(this.observed); this.observed = key; this.observation++;
      if (transition) {
        this.chatWid = undefined;
        this.closeEditor();
        if (this.host.panel() === 'schedule-compose') this.host.open(this.returnPanel);
        this.host.publish();
      }
    }
    if (this.chatWid || this.resolving || this.queue.runtime.sending || !s.conversationOpen || !s.name) return;
    const observation = this.observation;
    this.resolving = true;
    try {
      const resolved = resolvedSchema.safeParse(await this.host.execute(scheduledScript({ phase: 'resolve', nonce: randomUUID(), deadline: Date.now() + 3000 })));
      if (resolved.success && observation === this.observation && key === observationKey(this.host.snapshot())) {
        this.chatWid = resolved.data.destination.wid;
        const draft = [...this.voices.drafts.values()].find(d => d.destination.wid === this.chatWid);
        if (draft && this.host.panel() !== 'schedule-compose') { if(draft.jobId) {const job=this.host.store.state.scheduled.find(j=>j.id===draft.jobId);if(job&&!['sent','attempting'].includes(job.state))this.queue.hold(job.id,true);else await this.voices.detach(draft.id);} this.currentDraft = resolved.data.draft; this.queue.runtime.editor = this.voiceEditor(draft); this.returnPanel = null; this.host.open('schedule-compose'); }
        this.host.publish();
      }
    } finally {
      this.resolving = false;
      if (observation !== this.observation || key !== observationKey(this.host.snapshot())) void this.observe().catch(() => {});
    }
  }
  async openEditor(id?: string, voice = false) {
    if (this.queue.runtime.sending) throw new Error('A scheduled message is sending.');
    await this.voices.ready; await this.voices.settled();
    if (this.queue.runtime.editor) this.closeEditor();
    this.returnPanel = id && ['scheduled','scheduled-chat'].includes(this.host.panel() ?? '') ? this.host.panel() : null;
    if (id) {
      const job = this.jobs.find(j => j.id === id);
      if (!job || ['attempting','sent'].includes(job.state)) throw new Error('This message cannot be edited.');
      if(job.route==='native'){await this.native.refresh(job.destination);if(this.native.originalSent(id))throw Error('WhatsApp already sent the original message.');if(!this.native.availability.connected)throw Error('Needs WhatsApp connected');if((job as {editable?:boolean}).editable===false)throw Error('Edit it on your phone');}
      else this.queue.hold(id, true);
      this.queue.runtime.editor = { nonce: randomUUID(), destination: job.destination, fingerprint: job.fingerprint, text: job.text, file: job.file, due: job.due, jobId: id, native:job.route==='native', nativeRefused:job.route==='native'&&job.state==='failed' };
    } else {
      const snapshot = this.host.snapshot();
      if (!snapshot.name || snapshot.composing || snapshot.draftIssue) throw new Error('Open a text conversation first.');
      const resolved = resolvedSchema.parse(await this.host.execute(scheduledScript({ phase: 'resolve', nonce: randomUUID(), deadline: Date.now() + 3000 })));
      if (readChatTitle(snapshot.name) !== resolved.destination.title || snapshot.name !== this.host.snapshot().name) throw new Error('This conversation changed. Try again.');
      this.currentDraft = resolved.draft;
      this.chatWid = resolved.destination.wid;
      this.observed = observationKey(this.host.snapshot()); this.observation++;
      const cached = this.drafts.get(this.chatWid);
      this.queue.runtime.editor = { ...cached?.editor, destination: resolved.destination, fingerprint: resolved.fingerprint, nonce: randomUUID(), text: cached && cached.original === resolved.draft ? cached.editor.text : resolved.draft };
    }
    if(id) {const d=[...this.voices.drafts.values()].find(d=>d.jobId===id);if(d)this.queue.runtime.editor=this.voiceEditor(d);}
    if (!id) { const d = [...this.voices.drafts.values()].find(d=>d.destination.wid===this.chatWid); if (d) { if(d.jobId)this.queue.hold(d.jobId,true); this.queue.runtime.editor = this.voiceEditor(d); } }
    if (voice) await this.startVoice();
    await this.native.refresh(this.queue.runtime.editor?.destination);
    this.host.open('schedule-compose'); this.host.publish();
  }
  closeEditor(text?: string, due?: number, discard = false) {
    const editor = this.queue.runtime.editor; if (!editor || editor.busy) return;
    if (editor.voice) {
      editor.voice.recording = false;
      if (due !== undefined) editor.due = due;
      const id = editor.voice.id;
      if (discard || !editor.file&&!this.voices.drafts.get(id)?.segments.length) void this.voices.remove(id).catch(()=>{});
      else void this.voices.update(id, editor.due).catch(()=>{});
      if (editor.jobId) this.queue.hold(editor.jobId, false);
      delete this.queue.runtime.editor; return;
    }
    if (editor.jobId) {
      this.queue.hold(editor.jobId, false);
      const original = this.jobs.find(j => j.id === editor.jobId)?.file;
      if (editor.file && editor.file.id !== original?.id && !this.stored(editor.file)) void this.files.remove(editor.file);
    } else {
      if (text !== undefined) editor.text = text;
      if (due !== undefined) editor.due = due;
      this.drafts.set(editor.destination.wid, { editor, original: this.currentDraft });
      if (this.chatWid === editor.destination.wid) void this.host.draft(this.currentDraft, editor.text, editor.destination, editor.fingerprint).catch(()=>{});
    }
    delete this.queue.runtime.editor;
  }
  async action(action: Action) {
    if (!action.type.startsWith('schedule')) return false;
    const e = this.queue.runtime.editor;
    if(e?.busy && action.type!=='scheduleComposition')throw Error('Scheduling…');
    switch (action.type) {
      case 'scheduleComposition': this.localComposing = action.composing; this.queue.wake(); break;
      case 'scheduleUpdate': if (e?.nonce === action.nonce) { e.text = action.text; e.due = action.due; if(e.voice) await this.voices.update(e.voice.id, e.due); } break;
      case 'scheduleEnable': if(!action.enabled)this.pauseVoice(); this.queue.enable(action.enabled); await this.native.refresh(e?.destination); break;
      case 'scheduleVoiceInput': this.update(s=>{s.desktop.voiceInput=action.device;}); break;
      case 'scheduleVoice': if(action.operation==='start') await this.startVoice(); else if(e?.voice) { if(action.operation==='pause') this.pauseVoice(); else { const id=e.voice.id; e.voice.recording=false; await this.voices.remove(id); delete e.voice; delete e.file; await this.startVoice(false); } } break;
      case 'scheduleOpen': await this.openEditor(action.id, action.voice); break;
      case 'scheduleClose': this.closeEditor(action.text, action.due, action.discard); this.host.open(this.returnPanel); break;
      case 'scheduleFile': {
        if (!e) throw new Error('Open the schedule editor first.');
        if(e.voice||e.file?.kind==='voice') throw new Error('Discard the voice message first.');
        let file;
        if (!action.remove) {
          const selected = await dialog.showOpenDialog(this.host.win, { properties: ['openFile'], title: 'Attach photo, video or document' });
          if (selected.canceled || !selected.filePaths[0]) break;
          file = await this.files.copy(selected.filePaths[0]);
          if (this.queue.runtime.editor?.nonce !== e.nonce) { await this.files.remove(file); break; }
        }
        const original = e.jobId ? this.jobs.find(j => j.id === e.jobId)?.file : undefined;
        if (e.file && e.file.id !== original?.id && !this.stored(e.file)) await this.files.remove(e.file);
        e.file = file; break;
      }
      case 'scheduleSave': {
        if (!e || e.nonce !== action.nonce) throw new Error('This schedule editor changed.');
        if(e.voice?.recording) throw new Error('Pause the recording before saving.');
        if(e.voice) { const d=await this.voices.finalize(e.voice.id); e.file=d.file; if(!e.file) throw new Error('Record at least one second.'); }
        const snapshot = this.host.snapshot();
        if (!e.jobId && snapshot.composing) throw new Error('The chat or draft changed. Close and try again.');
        if (!e.jobId) {
          const current = resolvedSchema.parse(await this.host.execute(scheduledScript({phase:'resolve',nonce:randomUUID(),deadline:Date.now()+3000})));
          if (current.destination.wid !== e.destination.wid || current.destination.title !== e.destination.title || current.fingerprint !== e.fingerprint || current.draft !== this.currentDraft || this.queue.runtime.editor?.nonce !== e.nonce) throw new Error('This conversation changed. Try again.');
        }
        if(this.queue.runtime.editor?.nonce!==e.nonce||e.busy)throw Error('This schedule editor changed.');
        const old = this.jobs.find(j => j.id === (e.jobId??e.nativeIntentId));
        const job: ScheduledJob = { id: e.jobId ?? e.nativeIntentId ?? randomUUID(), route: 'local', state: 'pending', destination: e.destination, fingerprint: e.fingerprint,
          text: action.text, file: e.file, due: action.due, createdAt: old?.createdAt ?? Date.now() };
        if (action.sendNow && !e.jobId) throw new Error('Save this scheduled message first.');
        if(!action.sendNow){const invalid=scheduleTimeError(job.due);if(invalid)throw Error(invalid);}
        e.busy=true; this.host.publish();
        try {
          await this.native.refresh(e.destination);
          if(e.native&&e.jobId){const current=this.jobs.find(j=>j.id===e.jobId);if(e.originalSent||current?.state==='sent'){e.deliveredAt=current?.sentAt;throw Error('WhatsApp already sent this message. Your changes weren’t saved.');}if(!current)throw Error('This scheduled message was removed in WhatsApp. Your changes weren’t saved.');if('editable' in current&&current.editable===false)throw Error('Edit it on your phone');}
          if(action.sendNow&&old?.route==='native')throw Error('WhatsApp items cannot be sent now.');
          const nativeCopy=this.native.jobs.find(j=>j.id===old?.id);
          const hasNativeCopy=Boolean(nativeCopy?.nativeKind&&nativeCopy.native?.msgId&&['pending','failed'].includes(nativeCopy.state));
          const route=action.sendNow?{route:'local' as const}:scheduledRoute(e.voice?{kind:'voice'}:e.file,job.due,{...this.native.availability,count:Math.max(0,this.native.availability.count-(hasNativeCopy?1:0))});
          if(action.requireNative&&route.route!=='native'){
            e.nativeRefused=true;e.nativeError='routeChanged';e.nativeRetry=true;
            return true;
          }
          const useNative=route.route==='native'&&(!e.nativeRefused||action.requireNative);
          if(!useNative)this.queue.validateSave(job,Boolean(e.jobId)&&old?.route!=='native',action.sendNow,old?.route==='native'?old.id:undefined);
          if(useNative)this.native.validateIntent(job);
          if(old?.route==='native'){e.text=job.text;e.due=job.due;await this.native.remove(old,true,job);}
          if(useNative){
            const nativeJob=await this.native.schedule({...job,id:old?.id??job.id,fingerprint:this.native.fingerprint||job.fingerprint},job.file?this.files.grant(job.file):undefined);
            if(nativeJob.state==='failed'&&!e.jobId){e.nativeError='refusedReason';e.nativeRefused=true;e.nativeRetry=this.native.availability.count<30;e.nativeIntentId=nativeJob.id;return true;}
            if(!e.jobId){
              e.nativeRefused=false;delete e.nativeError;delete e.nativeIntentId;
              this.savedDraft={id:nativeJob.id,editor:{...e,busy:false,text:action.text,due:action.due},original:this.currentDraft};
              this.queue.runtime.notice={id:nativeJob.id,text:nativeJob.state==='waiting-whatsapp'?'Waiting for WhatsApp':`Scheduled in WhatsApp for ${new Date(job.due).toLocaleString()}`,until:Date.now()+5000};
              void this.host.draft(this.currentDraft,'',e.destination,e.fingerprint).catch(()=>{this.queue.runtime.notice={id:nativeJob.id,text:'Scheduled in WhatsApp. The original draft couldn’t be cleared; check the composer.',until:Date.now()+5000};this.host.publish();});this.drafts.delete(e.destination.wid);
            }
            // Same cleanup as the local path below: an edit that drops a local attachment frees its copy now.
            if(!this.host.store.durabilityWarning&&old?.file&&old.file.id!==e.file?.id)void this.files.remove(old.file);
            if(e.jobId)this.queue.hold(e.jobId,false);delete this.queue.runtime.editor;this.host.open(this.returnPanel);return true;
          }
          if(old?.route==='native'){e.nativeRefused=true;e.nativeIntentId=old.id;}
        } catch(error) {
          const sent=this.native.jobs.find(j=>j.id===old?.id&&j.state==='sent');if(sent)e.deliveredAt=sent.sentAt;
          throw error;
        } finally { e.busy=false;this.host.layout();this.host.publish(); }
        if(e.voice) await this.voices.markScheduled(e.voice.id,job.id);
        this.queue.save(job, Boolean(e.jobId)||old?.route==='native', action.sendNow);
        if(e.voice) { delete this.queue.runtime.editor; await this.voices.complete(e.voice.id, !this.host.store.durabilityWarning).catch(()=>{}); }
        // A failed directory sync can leave the previous manifest after a crash.
        // Keep its attachment until startup collection sees the durable manifest.
        if (!this.host.store.durabilityWarning && old?.file && old.file.id !== e.file?.id) void this.files.remove(old.file);
        if (e.jobId) this.queue.hold(e.jobId, false);
        else {
          this.savedDraft = { id: job.id, editor: { ...e, text: action.text, due: action.due }, original: this.currentDraft };
          if(e.file?.kind!=='voice') void this.host.draft(this.currentDraft, '', e.destination, e.fingerprint).catch(()=>{ this.queue.runtime.notice = {id:job.id,text:'Scheduled. The original draft couldn’t be cleared; check the composer.',until:Date.now()+5000}; this.host.publish(); }); this.drafts.delete(e.destination.wid);
          this.queue.runtime.notice = { id: job.id, text: `Scheduled for ${new Date(job.due).toLocaleString()}`, until: Date.now() + 5000 };
        }
        delete this.queue.runtime.editor; this.host.open(this.returnPanel); this.queue.wake(); break;
      }
      case 'scheduleNotNow': this.queue.postpone(); break;
      case 'scheduleClear': this.native.forgetSent(); for (const j of this.host.store.state.scheduled.filter(j => j.state === 'sent')) this.queue.discard(j.id); break;
      case 'scheduleJob': {
        const job = this.jobs.find(j => j.id === action.id); if (!job) throw new Error('This scheduled message was removed.');
        if(action.operation==='retry'||action.operation==='companion'){await this.openEditor(job.id);if(this.queue.runtime.editor)this.queue.runtime.editor.nativeRefused=action.operation==='companion';break;}
        if(job.route==='native'){
          if(action.operation==='send'||action.operation==='text-only')throw Error('WhatsApp items cannot be sent now.');
          if(action.operation==='discard'){await this.native.remove(job);if(job.file)await this.files.remove(job.file);if(e?.jobId===job.id){if(e.file&&e.file.id!==job.file?.id)await this.files.remove(e.file);delete this.queue.runtime.editor;this.host.open(this.returnPanel);}break;}
          if(action.operation==='undo'){
            const saved=this.savedDraft;
            if(!saved||saved.id!==job.id||Date.now()>(this.queue.runtime.notice?.until??0)||this.chatWid!==job.destination.wid||this.host.snapshot().draft)throw Error('The draft changed. Edit the scheduled message instead.');
            try{await this.native.remove(job);}catch{this.queue.runtime.notice={id:job.id,text:'Couldn’t undo. It’s still scheduled in WhatsApp.',until:Date.now()+5000};throw Error('Couldn’t undo. It’s still scheduled in WhatsApp.');}
            await this.host.draft('',job.text,job.destination,job.fingerprint);this.drafts.set(job.destination.wid,{editor:saved.editor,original:job.text});delete this.queue.runtime.notice;this.savedDraft=undefined;break;
          }
        }
        if (action.operation === 'discard') this.queue.discard(job.id);
        if (action.operation === 'copy') clipboard.writeText(job.text);
        if (action.operation === 'save-recording' && job.file?.kind === 'voice') { const selected=await dialog.showSaveDialog(this.host.win,{title:'Save recording',defaultPath:'Voice message.ogg',filters:[{name:'Ogg audio',extensions:['ogg']}]}); if(!selected.canceled&&selected.filePath) await this.files.saveAs(job.file,selected.filePath); }
        if (action.operation === 'send') { if (e?.jobId === job.id) this.closeEditor(); this.queue.sendNow(job.id); }
        if (action.operation === 'text-only') { if (!job.text.trim()) throw new Error('This message has no text.'); this.update(s => { delete s.scheduled.find(j => j.id === job.id)!.file; }); if (!this.host.store.durabilityWarning) await this.files.remove(job.file); this.queue.sendNow(job.id); }
        if (action.operation === 'open') await this.host.execute(scheduledScript({ phase: 'open', nonce: randomUUID(), deadline: Date.now() + 5000, destination: job.destination, fingerprint: job.fingerprint, text: '' }));
        if (action.operation === 'undo') {
          const saved = this.savedDraft;
          if (!['pending', 'waiting-whatsapp', 'waiting-draft'].includes(job.state) || !saved || saved.id !== job.id || Date.now() > (this.queue.runtime.notice?.until ?? 0) || this.chatWid !== job.destination.wid || this.host.snapshot().draft) throw new Error('The draft changed. Edit the scheduled message instead.');
          this.queue.hold(job.id, true);
          try {
            if(job.file?.kind==='voice') {
              const d=await this.voices.create({...saved.editor,file:job.file,jobId:undefined});
              await this.voices.update(d.id,saved.editor.due); await this.voices.markScheduled(d.id,job.id);
              try { this.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);}); }
              catch(error) { await this.voices.remove(d.id,true); throw error; }
              this.queue.runtime.editor=this.voiceEditor(d); this.host.open('schedule-compose');
            } else {
              await this.host.draft('', job.text, job.destination, job.fingerprint);
              // Keep the durable job until restoration succeeds.
              this.update(s => { s.scheduled = s.scheduled.filter(j => j.id !== job.id); });
              this.drafts.set(job.destination.wid, { editor: saved.editor, original: job.text });
            }
            delete this.queue.runtime.notice; this.savedDraft = undefined;
          } finally { this.queue.hold(job.id, false); }
        }
        break;
      }
    }
    this.host.layout(); this.host.publish(); return true;
  }
  private voiceEditor(d: VoiceDraft): ScheduleEditor { return { nonce:randomUUID(), destination:d.destination, fingerprint:d.fingerprint, text:'', due:d.due, jobId:d.jobId, file:d.file, voice:{id:d.id,recording:false,duration:d.duration,waveform:d.file?.waveform??[],revision:0} }; }
  async startVoice(recording = true) {
    const e=this.queue.runtime.editor; if(!e) throw new Error('Open scheduling first.');
    if(e.text.trim() || e.file && e.file.kind!=='voice') throw new Error('Clear the message first.');
    if(!e.voice) { const d=await this.voices.create(e); e.voice={id:d.id,recording,duration:d.duration,waveform:d.file?.waveform??[],revision:0}; }
    else { if(e.voice.duration>=900) throw new Error('Reached the 15-minute limit.'); e.voice.recording=recording; e.voice.revision++; }
  }
  pauseVoice() { const v=this.queue.runtime.editor?.voice; if(v) v.recording=false; this.host.publish(); this.queue.wake(); }
  async voiceRecording(id: string, phase: 'segment'|'finish') {
    const e=this.queue.runtime.editor;
    if(phase==='segment') { if(e?.voice?.id!==id||!e.voice.recording||!this.queue.enabled()) throw new Error('This recording is paused.'); return this.voices.segment(id); }
    const d=await this.voices.finalize(id);
    const current=this.queue.runtime.editor;
    if(current?.voice?.id===id) { current.voice={...current.voice,recording:false,duration:d.duration,waveform:d.file?.waveform??[]}; current.file=d.file; }
    this.host.layout(); this.host.publish(); this.queue.wake();
  }
  async attach(bytes: Uint8Array, name: string, mime: string, nonce: string) {
    const e = this.queue.runtime.editor;
    if (!e || e.nonce !== nonce) throw new Error('This schedule editor changed.');
    if(e.voice||e.file?.kind==='voice') throw new Error('Discard the voice message first.');
    const file = await this.files.copyBytes(bytes, name, mime);
    if (this.queue.runtime.editor?.nonce !== nonce) { await this.files.remove(file); return; }
    const original = e.jobId ? this.jobs.find(j => j.id === e.jobId)?.file : undefined;
    if (e.file && e.file.id !== original?.id && !this.stored(e.file)) await this.files.remove(e.file);
    e.file = file; this.host.publish();
  }
  close() {
    this.closed=true;clearTimeout(this.nativeTimer);this.queue.close(); this.files.close();
    for (const { editor: e } of this.drafts.values()) if (e.file && !this.host.store.state.scheduled.some(j => j.file?.id === e.file!.id)) void this.files.remove(e.file);
    const editor = this.queue.runtime.editor;
    if (!editor?.voice && editor?.file && !this.host.store.state.scheduled.some(j => j.file?.id === editor.file!.id)) void this.files.remove(editor.file);
  }
}
