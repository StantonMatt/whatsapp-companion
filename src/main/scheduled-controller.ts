import { randomUUID } from 'node:crypto';
import { clipboard, dialog, Notification, type BrowserWindow } from 'electron';
import { z } from 'zod';
import type { Action, Panel, Snapshot } from '../shared/model';
import { SCHEDULE_GRACE, scheduleDestinationSchema, scheduleResultSchema, type ScheduleEditor, type ScheduleDestination, type ScheduledJob } from '../shared/scheduled-message';
import { readChatTitle } from '../shared/chat-title';
import { ScheduledQueue } from './scheduled-queue';
import { ScheduledFiles } from './scheduled-files';
import { scheduledScript } from './scheduled-page';
import type { Store } from './store';
type Host = {
  store: Store; directory: string; win: BrowserWindow; execute(script: string): Promise<unknown>;
  startAtLogin(): boolean; snapshot(): Snapshot; ready(): boolean; blocked(): boolean; busy(): boolean;
  publish(): void; layout(): void; beforeSend(): void | string | Promise<string | undefined>; panel(): Panel; open(panel: Panel): void;
  draft(expected: string, text: string, destination: ScheduleDestination, fingerprint: string): Promise<void>;
};
const resolvedSchema = z.object({ destination: scheduleDestinationSchema, fingerprint: z.string().max(200), draft: z.string().max(8000) }).strict();
const observationKey = (s: Snapshot) => `${s.conversationOpen}|${s.name}|${s.chatId ?? ''}|${s.settingsId ?? ''}`;
export class ScheduledController {
  readonly queue: ScheduledQueue;
  readonly files: ScheduledFiles;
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
    this.queue = new ScheduledQueue({
      durable: () => !host.store.durabilityWarning, read: () => host.store.state, update: change => host.store.update(change),
      ready: () => host.ready() && !host.busy(), blocked: () => host.blocked(),
      composing: () => host.snapshot().composing || this.localComposing,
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
  }
  start() { void this.files.collect(this.host.store.state.scheduled.filter(j => j.state !== 'sent').flatMap(j => j.file ? [j.file] : [])).catch(() => this.queue.disable('Scheduled attachment cleanup failed.')); this.queue.start(); }
  activity() { this.lastActivity = Date.now(); }
  get runtime() { return { ...structuredClone(this.queue.runtime), chatWid: this.chatWid, connected: this.host.ready(), startAtLogin: this.host.startAtLogin() }; }
  async observe() {
    if (!this.host.store.state.global.scheduledSend && !this.host.store.state.scheduled.length) return;
    const s = this.host.snapshot(), key = observationKey(s);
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
        this.host.publish();
      }
    } finally {
      this.resolving = false;
      if (observation !== this.observation || key !== observationKey(this.host.snapshot())) void this.observe().catch(() => {});
    }
  }
  async openEditor(id?: string) {
    if (this.queue.runtime.sending) throw new Error('A scheduled message is sending.');
    if (this.queue.runtime.editor) this.closeEditor();
    this.returnPanel = id && ['scheduled','scheduled-chat'].includes(this.host.panel() ?? '') ? this.host.panel() : null;
    if (id) {
      const job = this.host.store.state.scheduled.find(j => j.id === id);
      if (!job || ['attempting','sent'].includes(job.state)) throw new Error('This message cannot be edited.');
      this.queue.hold(id, true);
      this.queue.runtime.editor = { nonce: randomUUID(), destination: job.destination, fingerprint: job.fingerprint, text: job.text, file: job.file, due: job.due, jobId: id };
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
    this.host.open('schedule-compose'); this.host.publish();
  }
  closeEditor(text?: string, due?: number) {
    const editor = this.queue.runtime.editor; if (!editor) return;
    if (editor.jobId) {
      this.queue.hold(editor.jobId, false);
      const original = this.host.store.state.scheduled.find(j => j.id === editor.jobId)?.file;
      if (editor.file && editor.file.id !== original?.id) void this.files.remove(editor.file);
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
    switch (action.type) {
      case 'scheduleComposition': this.localComposing = action.composing; this.queue.wake(); break;
      case 'scheduleUpdate': if (e?.nonce === action.nonce) { e.text = action.text; e.due = action.due; } break;
      case 'scheduleEnable': this.queue.enable(action.enabled); break;
      case 'scheduleOpen': await this.openEditor(action.id); break;
      case 'scheduleClose': this.closeEditor(action.text, action.due); this.host.open(this.returnPanel); break;
      case 'scheduleFile': {
        if (!e) throw new Error('Open the schedule editor first.');
        let file;
        if (!action.remove) {
          const selected = await dialog.showOpenDialog(this.host.win, { properties: ['openFile'], title: 'Attach photo, video or document' });
          if (selected.canceled || !selected.filePaths[0]) break;
          file = await this.files.copy(selected.filePaths[0]);
          if (this.queue.runtime.editor?.nonce !== e.nonce) { await this.files.remove(file); break; }
        }
        const original = e.jobId ? this.host.store.state.scheduled.find(j => j.id === e.jobId)?.file : undefined;
        if (e.file && e.file.id !== original?.id) await this.files.remove(e.file);
        e.file = file; break;
      }
      case 'scheduleSave': {
        if (!e || e.nonce !== action.nonce) throw new Error('This schedule editor changed.');
        const snapshot = this.host.snapshot();
        if (!e.jobId && snapshot.composing) throw new Error('The chat or draft changed. Close and try again.');
        if (!e.jobId) {
          const current = resolvedSchema.parse(await this.host.execute(scheduledScript({phase:'resolve',nonce:randomUUID(),deadline:Date.now()+3000})));
          if (current.destination.wid !== e.destination.wid || current.destination.title !== e.destination.title || current.fingerprint !== e.fingerprint || current.draft !== this.currentDraft || this.queue.runtime.editor?.nonce !== e.nonce) throw new Error('This conversation changed. Try again.');
        }
        const old = e.jobId ? this.host.store.state.scheduled.find(j => j.id === e.jobId) : undefined;
        const job: ScheduledJob = { id: e.jobId ?? randomUUID(), route: 'local', state: 'pending', destination: e.destination, fingerprint: e.fingerprint,
          text: action.text, file: e.file, due: action.due, createdAt: old?.createdAt ?? Date.now() };
        if (action.sendNow && !e.jobId) throw new Error('Save this scheduled message first.');
        this.queue.save(job, Boolean(e.jobId), action.sendNow);
        // A failed directory sync can leave the previous manifest after a crash.
        // Keep its attachment until startup collection sees the durable manifest.
        if (!this.host.store.durabilityWarning && old?.file && old.file.id !== e.file?.id) void this.files.remove(old.file);
        if (e.jobId) this.queue.hold(e.jobId, false);
        else {
          this.savedDraft = { id: job.id, editor: { ...e, text: action.text, due: action.due }, original: this.currentDraft };
          void this.host.draft(this.currentDraft, '', e.destination, e.fingerprint).catch(()=>{ this.queue.runtime.notice = {id:job.id,text:'Scheduled. The original draft couldn’t be cleared; check the composer.',until:Date.now()+5000}; this.host.publish(); }); this.drafts.delete(e.destination.wid);
          this.queue.runtime.notice = { id: job.id, text: `Scheduled for ${new Date(job.due).toLocaleString()}`, until: Date.now() + 5000 };
        }
        delete this.queue.runtime.editor; this.host.open(this.returnPanel); this.queue.wake(); break;
      }
      case 'scheduleNotNow': this.queue.postpone(); break;
      case 'scheduleClear': for (const j of this.host.store.state.scheduled.filter(j => j.state === 'sent')) this.queue.discard(j.id); break;
      case 'scheduleJob': {
        const job = this.host.store.state.scheduled.find(j => j.id === action.id); if (!job) throw new Error('This scheduled message was removed.');
        if (action.operation === 'discard') this.queue.discard(job.id);
        if (action.operation === 'copy') clipboard.writeText(job.text);
        if (action.operation === 'send') { if (e?.jobId === job.id) this.closeEditor(); this.queue.sendNow(job.id); }
        if (action.operation === 'text-only') { if (!job.text.trim()) throw new Error('This message has no text.'); this.host.store.update(s => { delete s.scheduled.find(j => j.id === job.id)!.file; }); if (!this.host.store.durabilityWarning) await this.files.remove(job.file); this.queue.sendNow(job.id); }
        if (action.operation === 'open') await this.host.execute(scheduledScript({ phase: 'open', nonce: randomUUID(), deadline: Date.now() + 5000, destination: job.destination, fingerprint: job.fingerprint, text: '' }));
        if (action.operation === 'undo') {
          const saved = this.savedDraft;
          if (!['pending', 'waiting-whatsapp', 'waiting-draft'].includes(job.state) || !saved || saved.id !== job.id || Date.now() > (this.queue.runtime.notice?.until ?? 0) || this.chatWid !== job.destination.wid || this.host.snapshot().draft) throw new Error('The draft changed. Edit the scheduled message instead.');
          this.queue.hold(job.id, true);
          try {
            await this.host.draft('', job.text, job.destination, job.fingerprint);
            // Keep the durable job until restoration succeeds, and retain its
            // attachment in the cached editor after removing it from the queue.
            this.host.store.update(s => { s.scheduled = s.scheduled.filter(j => j.id !== job.id); });
            this.drafts.set(job.destination.wid, { editor: saved.editor, original: job.text });
            delete this.queue.runtime.notice; this.savedDraft = undefined;
          } finally { this.queue.hold(job.id, false); }
        }
        break;
      }
    }
    this.host.layout(); this.host.publish(); return true;
  }
  async attach(bytes: Uint8Array, name: string, mime: string, nonce: string) {
    const e = this.queue.runtime.editor;
    if (!e || e.nonce !== nonce) throw new Error('This schedule editor changed.');
    const file = await this.files.copyBytes(bytes, name, mime);
    if (this.queue.runtime.editor?.nonce !== nonce) { await this.files.remove(file); return; }
    const original = e.jobId ? this.host.store.state.scheduled.find(j => j.id === e.jobId)?.file : undefined;
    if (e.file && e.file.id !== original?.id) await this.files.remove(e.file);
    e.file = file; this.host.publish();
  }
  close() {
    this.queue.close(); this.files.close();
    for (const { editor: e } of this.drafts.values()) if (e.file && !this.host.store.state.scheduled.some(j => j.file?.id === e.file!.id)) void this.files.remove(e.file);
    const editor = this.queue.runtime.editor;
    if (editor?.file && !this.host.store.state.scheduled.some(j => j.file?.id === editor.file!.id)) void this.files.remove(editor.file);
  }
}
