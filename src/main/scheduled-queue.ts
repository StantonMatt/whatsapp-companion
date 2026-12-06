import { randomUUID } from 'node:crypto';
import type { State } from '../shared/model';
import { SCHEDULE_GRACE, scheduleTimeError, type ScheduledJob, type ScheduleResult, type ScheduleRuntime } from '../shared/scheduled-message';

type QueueHost = {
  read(): State; update(change: (state: State) => void): void;
  durable(): boolean; ready(): boolean; active(): boolean; composing(): boolean; blocked(): boolean;
  send(job: ScheduledJob): Promise<ScheduleResult>; publish(): void; removeFile(job: ScheduledJob): void;
  missed?(count: number): void;
};
const waiting = (j: ScheduledJob) => j.route === 'local' && ['pending', 'waiting-whatsapp', 'waiting-draft'].includes(j.state);
// One durable queue and one wall-clock timer. A route is injected so native
// scheduling can be implemented separately without changing local crash safety.
export class ScheduledQueue {
  runtime: ScheduleRuntime = {};
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private closed = false;
  private held = new Set<string>();
  private latched = false;
  private retryAfter = new Map<string, number>();
  constructor(private host: QueueHost) {}
  start() {
    if (this.host.read().scheduled.some(j => j.state === 'attempting' || j.state === 'sent' && (j.sentAt ?? 0) < Date.now() - 7 * 86400_000)) this.host.update(s => {
      for (const j of s.scheduled) if (j.route === 'local' && j.state === 'attempting') { j.state = 'unknown'; j.reason = 'Not confirmed · check the chat first'; }
      s.scheduled = s.scheduled.filter(j => j.state !== 'sent' || (j.sentAt ?? 0) >= Date.now() - 7 * 86400_000);
    });
    this.wake();
  }
  project(state: State) {
    return this.latched && state.global.scheduledSend ? { ...state, global: { ...state.global, scheduledSend: false, scheduledDisabledReason: this.runtime.disabledReason } } : state;
  }
  enabled() { return !this.latched && this.host.read().global.scheduledSend; }
  enable(value: boolean) {
    if (value && this.host.blocked()) throw new Error('Scheduled messages are paused until WhatsApp is ready.');
    this.host.update(s => { s.global.scheduledSend = value; if (value) { delete s.global.scheduledDisabledReason; s.global.scheduledNoticeSeen = true; } });
    if (value) { this.latched = false; delete this.runtime.disabledReason; }
    else delete this.runtime.countdown;
    this.host.publish(); this.wake();
  }
  disable(reason: string) {
    this.latched = true; delete this.runtime.countdown; this.runtime.disabledReason = reason;
    try { this.host.update(s => { s.global.scheduledSend = false; s.global.scheduledDisabledReason = reason; }); }
    finally { this.host.publish(); }
  }
  hold(id: string, value: boolean) { if (value) this.held.add(id); else this.held.delete(id); this.wake(); }
  validateSave(job: ScheduledJob, editing = false, sendNow = false, replacingNativeId?:string) {
    if (job.route !== 'local') throw new Error('Native items cannot enter the local sender.');
    if (!this.enabled()) throw new Error('Turn on scheduled messages first.');
    const error = sendNow && editing ? '' : scheduleTimeError(job.due); if (error) throw new Error(error);
    const scheduled=this.host.read().scheduled.filter(j=>j.id!==replacingNativeId||j.route!=='native');
    const index=scheduled.findIndex(j=>j.id===job.id);
    if (editing && (index < 0 || scheduled[index].state === 'attempting')) throw new Error('This scheduled message changed.');
    if (!editing && (index >= 0 || scheduled.length >= 200 || scheduled.filter(j => waiting(j) && j.destination.wid === job.destination.wid).length >= 30)) throw new Error('The scheduled message queue is full.');
  }
  save(job: ScheduledJob, editing = false, sendNow = false) {
    this.validateSave(job,editing,sendNow);
    if (sendNow) job = { ...job, due: Date.now() };
    this.host.update(s => {
      const index = s.scheduled.findIndex(j => j.id === job.id);
      if (editing) s.scheduled[index] = job; else s.scheduled.push(job);
    });
    this.retryAfter.delete(job.id);
    this.host.publish(); this.wake();
  }
  discard(id: string) {
    const job = this.host.read().scheduled.find(j => j.id === id);
    if (!job || job.state === 'attempting') throw new Error('This scheduled message is sending.');
    this.host.update(s => { s.scheduled = s.scheduled.filter(j => j.id !== id); });
    this.host.removeFile(job); this.held.delete(id); this.retryAfter.delete(id);
    if (this.runtime.countdown?.id === id) delete this.runtime.countdown;
    this.host.publish(); this.wake();
  }
  sendNow(id: string) {
    if (!this.enabled()) throw new Error('Turn on scheduled messages first.');
    this.patch(id, j => { if (j.route !== 'local' || ['attempting', 'sent'].includes(j.state)) throw new Error('This message cannot be sent again.'); j.state = 'pending'; j.due = Date.now(); delete j.waitUntil; delete j.reason; });
    this.held.delete(id); this.retryAfter.delete(id); this.wake();
  }
  postpone() {
    const id = this.runtime.countdown?.id; delete this.runtime.countdown;
    if (id) this.patch(id, j => { j.due = Date.now() + 5 * 60_000; j.state = 'pending'; });
    this.wake();
  }
  private patch(id: string, change: (job: ScheduledJob) => void) {
    this.host.update(s => { const j = s.scheduled.find(j => j.id === id); if (j) change(j); }); this.host.publish();
  }
  wake = () => {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.closed || this.running) return;
    void this.tick().catch(() => { try { this.disable('Scheduled messages stopped after a storage or send error.'); } catch { /* Runtime latch remains authoritative. */ } }).finally(() => {
      if (this.closed || !this.host.read().scheduled.some(j => waiting(j) || j.state === 'sent') && !this.runtime.notice) return;
      const now = Date.now(), next = this.host.read().scheduled.filter(waiting).filter(j => !this.held.has(j.id)).map(j => Math.max(now + 1000, j.due));
      if (this.runtime.notice) next.push(Math.max(now + 50, this.runtime.notice.until));
      const delay = this.runtime.countdown ? Math.max(50, this.runtime.countdown.until - now) : Math.max(1000, Math.min(60_000, ...next.map(d => d - now)));
      this.timer = setTimeout(this.wake, delay);
    });
  };
  private async tick() {
    this.running = true;
    try {
      const now = Date.now(); let missed = 0;
      if (this.host.read().scheduled.some(j => j.state === 'sent' && (j.sentAt ?? 0) < now - 7 * 86400_000)) this.host.update(s => { s.scheduled = s.scheduled.filter(j => j.state !== 'sent' || (j.sentAt ?? 0) >= now - 7 * 86400_000); });
      if (this.runtime.notice && now >= this.runtime.notice.until) delete this.runtime.notice;
      for (const j of this.host.read().scheduled.filter(waiting)) {
        if (this.held.has(j.id)) continue;
        if (now - j.due > SCHEDULE_GRACE && j.state === 'pending') { this.patch(j.id, x => { x.state = 'missed'; x.reason = 'Missed · Companion wasn’t running'; }); missed++; }
        else if (j.state !== 'pending' && now > (j.waitUntil ?? j.due + SCHEDULE_GRACE)) this.patch(j.id, x => { x.state = 'failed'; x.reason = j.state === 'waiting-draft' ? 'There was a draft in this chat' : 'WhatsApp wasn’t connected'; });
      }
      if (missed) this.host.missed?.(missed);
      if (!this.enabled() || this.host.blocked() || this.host.composing()) { delete this.runtime.countdown; return; }
      const j = this.host.read().scheduled.filter(waiting).filter(j => j.due <= now && !this.held.has(j.id) && now >= (this.retryAfter.get(j.id) ?? 0)).sort((a,b) => Number(a.state === 'waiting-draft') - Number(b.state === 'waiting-draft') || a.due - b.due)[0];
      if (!j) { delete this.runtime.countdown; return; }
      if (!this.host.ready()) { if (j.state !== 'waiting-whatsapp') this.patch(j.id, x => { x.state = 'waiting-whatsapp'; x.waitUntil = j.due + SCHEDULE_GRACE; }); return; }
      const attempts = this.host.read().scheduledAttempts;
      if (attempts.some(t => now - t < 30_000) || attempts.filter(t => now - t < 3600_000).length >= 10 || attempts.filter(t => now - t < 86400_000).length >= 30) return;
      if (this.host.active()) {
        if (this.runtime.countdown?.id !== j.id) { this.runtime.countdown = { id: j.id, title: j.destination.title, until: now + 10_000 }; this.host.publish(); return; }
        if (now < this.runtime.countdown.until) return;
      }
      delete this.runtime.countdown;
      // Commit the one-use attempt before executing any page code. A crash at
      // any subsequent point is unknown on restart and cannot automatically retry.
      this.host.update(s => {
        const job = s.scheduled.find(x => x.id === j.id)!;
        job.state = 'attempting'; job.attemptedAt = now; job.attemptId = randomUUID();
        s.scheduledAttempts = [...s.scheduledAttempts.filter(t => now - t < 86400_000), now];
      });
      if (!this.host.durable()) { this.disable('Scheduled messages paused because the attempt could not be saved durably.'); return; }
      if (this.runtime.notice?.id === j.id) delete this.runtime.notice;
      this.runtime.sending = { title: j.destination.title }; this.host.publish();
      let result: ScheduleResult;
      try { result = await this.host.send(this.host.read().scheduled.find(x => x.id === j.id)!); }
      catch { result = { outcome: 'unknown', code: 'Not confirmed · check the chat first', fatal: true }; }
      delete this.runtime.sending;
      this.patch(j.id, x => {
        if (result.outcome === 'confirmed') { x.state = 'sent'; x.sentAt = Date.now(); delete x.reason; }
        else if (result.code === 'draft') { x.state = 'waiting-draft'; x.waitUntil = j.waitUntil ?? j.due + SCHEDULE_GRACE; }
        else if (result.code === 'expired' && result.outcome === 'not-sent') { x.state = 'missed'; x.reason = 'Missed · Companion wasn’t running'; }
        else { x.state = result.outcome === 'unknown' ? 'unknown' : 'failed'; x.reason = result.code; }
      });
      if (result.code === 'draft' && result.outcome === 'not-sent') {
        // A draft rejection never invoked the sender. Yield to other chats and
        // retry this chat without consuming the persisted send budget.
        this.retryAfter.set(j.id, Date.now() + 30_000);
        this.host.update(s => { const index = s.scheduledAttempts.lastIndexOf(now); if (index >= 0) s.scheduledAttempts.splice(index, 1); });
      } else this.retryAfter.delete(j.id);
      if (result.outcome === 'confirmed') this.host.removeFile(j);
      if (result.fatal) this.disable(result.code);
    } finally { this.running = false; this.host.publish(); }
  }
  close() { this.closed = true; clearTimeout(this.timer); }
}
