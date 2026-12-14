import { constants } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { scheduleDestinationSchema, scheduledFileSchema, type ScheduledJob, type ScheduleEditor } from '../shared/scheduled-message';
import { oggOpus, voiceWaveform } from '../shared/voice-format';
import type { ScheduledFiles } from './scheduled-files';
const uuid = z.string().uuid();
const draftSchema = z.object({ id: uuid, destination: scheduleDestinationSchema, fingerprint: z.string().max(200), due: z.number().optional(), jobId: uuid.optional(), scheduledJobId: uuid.optional(),
  source: uuid.optional(), segments: z.array(uuid).max(200), peaks: z.array(z.number().min(0).max(1)).max(18000), duration: z.number().min(0).max(900), file: scheduledFileSchema.optional() }).strict();
export type VoiceDraft = z.infer<typeof draftSchema>;
export class VoiceDrafts {
  readonly drafts = new Map<string, VoiceDraft>();
  readonly directory: string;
  readonly ready: Promise<void>;
  private dirty = new Set<string>();
  private completed = new Map<string, VoiceDraft>();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(directory: string, private files: ScheduledFiles, private jobs: () => ScheduledJob[] = () => []) {
    this.directory = join(directory, 'voice-drafts');
    this.ready = this.load();
  }
  private async load() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const parsed = draftSchema.safeParse(JSON.parse(await readFile(join(this.directory, name), 'utf8')));
      if (!parsed.success || `${parsed.data.id}.json` !== name) throw new Error('A voice draft could not be recovered.');
      this.drafts.set(parsed.data.id, parsed.data);
    }
    // MediaRecorder may have died before its final chunk. Complete Opus blocks
    // in the durable prefix are enough to rebuild a playable recording.
    for (const d of [...this.drafts.values()]) {
      if(d.jobId&&!this.jobs().some(j=>j.id===d.jobId&&!['sent','attempting'].includes(j.state))) { delete d.jobId; await this.save(d); }
      if(d.scheduledJobId&&this.jobs().some(j=>j.id===d.scheduledJobId&&j.file?.id===d.file?.id)) { await this.discard(d,true); continue; }
      if(d.segments.length) { this.dirty.add(d.id); await this.finish(d).catch(()=>{}); }
    }
    const referenced=new Set([...this.drafts.values()].flatMap(d=>[...d.segments.map(id=>`${id}.webm`), ...(d.source ? [`${d.source}.ogg`] : [])]));
    for(const name of await readdir(this.directory)) if(/^[a-f0-9-]{36}\.(webm|ogg|tmp)$/.test(name)&&!referenced.has(name)) await unlink(join(this.directory,name));
  }
  settled() { return this.tail; }
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(() => this.ready).then(fn); this.tail = next.catch(() => {}); return next;
  }
  private async sync(path: string, bytes: Uint8Array | string, append = false) {
    const fd = await open(path, (append ? constants.O_APPEND : constants.O_TRUNC) | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { await fd.writeFile(bytes); await fd.sync(); } finally { await fd.close(); }
  }
  private async save(draft: VoiceDraft) {
    const temp = join(this.directory, `${draft.id}.tmp`), path = join(this.directory, `${draft.id}.json`);
    await this.sync(temp, JSON.stringify(draftSchema.parse(draft))); await rename(temp, path);
    if (process.platform !== 'win32') { const fd = await open(this.directory, 'r'); try { await fd.sync(); } finally { await fd.close(); } }
  }
  create(editor: ScheduleEditor) {
    return this.run(async () => {
      const d: VoiceDraft = { id: randomUUID(), destination: editor.destination, fingerprint: editor.fingerprint, due: editor.due, jobId: editor.jobId, segments: [], peaks: [], duration: 0 };
      if (editor.file?.kind === 'voice') { d.file = editor.file; await this.preserveSource(d); }
      await this.save(d); this.drafts.set(d.id, d); return d;
    });
  }
  private async preserveSource(d: VoiceDraft) {
    const file = d.file;
    if (!file || d.source || d.segments.length) return;
    const response = await this.files.response(new Request(this.files.grant(file)));
    if (!response.ok) throw new Error('The recording is missing.');
    const source = randomUUID();
    await this.sync(join(this.directory, `${source}.ogg`), new Uint8Array(await response.arrayBuffer()));
    d.source = source;
    d.duration = file.duration!; d.peaks = file.waveform!.map(peak => peak / 100);
  }
  segment(id: string) { return this.run(async () => { const d = this.get(id); if (d.duration >= 900 || d.segments.length >= 200) throw new Error('Reached the 15-minute limit.'); await this.preserveSource(d); const segment = randomUUID(); d.segments.push(segment); await this.save(d); return segment; }); }
  append(id: string, segment: string, bytes: Uint8Array, peaks: number[], duration: number) {
    return this.run(async () => {
      const d = this.get(id); if (d.segments.at(-1) !== segment) throw new Error('This recording changed.');
      const path = join(this.directory, `${segment}.webm`), stat = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).then(async f => { try { return await f.stat(); } finally { await f.close(); } }).catch(e => { if (e.code === 'ENOENT') return undefined; throw e; });
      if ((stat?.size ?? 0) + bytes.length > 16 * 1024 * 1024) throw new Error('The recording is too large.');
      await this.sync(path, bytes, true); this.dirty.add(id); d.duration = Math.min(900, duration); d.peaks = [...d.peaks, ...peaks].slice(0, 18000); await this.save(d);
    });
  }
  get(id: string) { const d = this.drafts.get(uuid.parse(id)); if (!d) throw new Error('This voice draft is missing.'); return d; }
  detach(id:string) { return this.run(async()=>{const d=this.get(id);delete d.jobId;delete d.scheduledJobId;await this.save(d);return d;}); }
  markScheduled(id:string, jobId:string) { return this.run(async()=>{const d=this.get(id);d.scheduledJobId=uuid.parse(jobId);await this.save(d);}); }
  update(id: string, due?: number) { return this.run(async () => { const d = this.get(id); d.due = due; await this.save(d); }); }
  finalize(id: string) { return this.run(() => this.finish(this.get(id))); }
  private async finish(d: VoiceDraft) {
    if(d.file&&!this.dirty.has(d.id)) return d;
    const segments: Uint8Array[] = [];
    for (const id of d.segments) {
      const fd = await open(join(this.directory, `${id}.webm`), constants.O_RDONLY | constants.O_NOFOLLOW).catch(e => { if (e.code === 'ENOENT') return undefined; throw e; });
      if (!fd) continue;
      try { const bytes = await fd.readFile(); if (bytes.length) segments.push(bytes); } finally { await fd.close(); }
    }
    if (!segments.length) return d;
    let original: Uint8Array | undefined;
    if (d.source) {
      const fd = await open(join(this.directory, `${d.source}.ogg`), constants.O_RDONLY | constants.O_NOFOLLOW);
      try { original = await fd.readFile(); } finally { await fd.close(); }
    }
    const result = oggOpus(segments, original); if (result.duration < 1) { d.duration = result.duration; await this.save(d); return d; }
    const file = await this.files.copyBytes(result.bytes, 'Voice message.ogg', 'audio/ogg; codecs=opus');
    const old = d.file; d.file = scheduledFileSchema.parse({ ...file, kind: 'voice', duration: result.duration, waveform: voiceWaveform(d.peaks) }); d.duration = result.duration;
    await this.save(d); this.dirty.delete(d.id); if (old && !this.jobs().some(j => j.file?.id === old.id)) await this.files.remove(old); return d;
  }
  complete(id: string, durable: boolean) {
    return this.run(async () => {
      const d = this.get(id);
      // An uncertain manifest may disappear after a crash. Leave its durable
      // recovery checkpoint on disk, without reopening it as an active draft.
      if (durable) await this.discard(d, true);
      else { this.drafts.delete(id); this.completed.set(id, d); }
    });
  }
  collectCompleted() {
    return this.run(async () => {
      for (const d of this.completed.values()) {
        await this.discard(d, true); this.completed.delete(d.id);
      }
    });
  }
  remove(id: string, keepFile = false) { return this.run(() => this.discard(this.get(id),keepFile)); }
  private async discard(d:VoiceDraft, keepFile:boolean) {
    const id=d.id; await unlink(join(this.directory, `${id}.json`)); this.drafts.delete(id);
    for (const segment of d.segments) await unlink(join(this.directory, `${segment}.webm`)).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (d.source) await unlink(join(this.directory, `${d.source}.ogg`)).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (!keepFile && !this.jobs().some(j => j.file?.id === d.file?.id)) await this.files.remove(d.file);
    if (process.platform !== 'win32') { const fd = await open(this.directory, 'r'); try { await fd.sync(); } finally { await fd.close(); } }
  }
}
