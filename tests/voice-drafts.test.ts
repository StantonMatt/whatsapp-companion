import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';import{readFileSync}from'node:fs';
import { tmpdir } from 'node:os';import{join}from'node:path';import{randomUUID}from'node:crypto';
import { recordedOggOpus, webmOpus } from '../src/shared/voice-format';
import { ScheduledFiles } from '../src/main/scheduled-files';import{VoiceDrafts}from'../src/main/voice-drafts';
let directory:string,files:ScheduledFiles,voice:VoiceDrafts;
const editor={nonce:randomUUID(),destination:{wid:'123@c.us',title:'Self',kind:'direct' as const},fingerprint:'fixture',text:'',due:Date.now()+3600000};
const tone=readFileSync('tests/fixtures/voice.webm');
beforeEach(async()=>{directory=await mkdtemp(join(tmpdir(),'voice-draft-'));files=new ScheduledFiles(directory);voice=new VoiceDrafts(directory,files);await voice.ready;});
afterEach(async()=>{files.close();await rm(directory,{recursive:true,force:true});});
test('chunks persist before finalization and a fresh instance recovers a playable paused draft',async()=>{
 const d=await voice.create(editor),segment=await voice.segment(d.id);await voice.append(d.id,segment,tone,[.1,.8,.2],2.5);
 expect(await readFile(join(voice.directory,segment+'.webm'))).toEqual(tone);
 const recovered=new VoiceDrafts(directory,files);await recovered.ready;const draft=recovered.get(d.id);expect(draft.file).toMatchObject({kind:'voice',mime:'audio/ogg; codecs=opus'});expect(draft.duration).toBeGreaterThan(2.4);expect(draft.file?.waveform).toHaveLength(64);
 const response=await files.response(new Request(files.grant(draft.file!)));expect(response.ok).toBe(true);expect(Buffer.from(await response.arrayBuffer()).subarray(0,4).toString()).toBe('OggS');
 await recovered.remove(d.id);expect(await readdir(voice.directory)).toEqual([]);
});
test('finalize is stable, resume appends, and scheduling retains only the final attachment',async()=>{
 const d=await voice.create(editor);const segment=await voice.segment(d.id);await voice.append(d.id,segment,tone,[.2],2.5);await voice.finalize(d.id);const original=d.file!;await voice.finalize(d.id);expect(d.file).toEqual(original);
 const next=await voice.segment(d.id);await voice.append(d.id,next,tone,[.8],5);await voice.finalize(d.id);expect(d.duration).toBeGreaterThan(4.9);expect(d.file?.id).not.toBe(original.id);expect(await readdir(files.directory)).toHaveLength(1);
 await voice.remove(d.id,true);expect(await readdir(files.directory)).toHaveLength(1);expect(await readdir(voice.directory)).toEqual([]);
});
test('stale segment chunks never enter another recording',async()=>{const d=await voice.create(editor),one=await voice.segment(d.id);await voice.segment(d.id);await expect(voice.append(d.id,one,tone,[],2)).rejects.toThrow('changed');});
test('a crash after durable scheduling cannot restore an already scheduled voice draft',async()=>{
 const d=await voice.create(editor),segment=await voice.segment(d.id);await voice.append(d.id,segment,tone,[.2],2.5);await voice.finalize(d.id);const jobId=randomUUID();await voice.markScheduled(d.id,jobId);const original=d.file!;
 const recovered=new VoiceDrafts(directory,files,()=>[{id:jobId,file:original} as any]);await recovered.ready;expect(recovered.drafts.size).toBe(0);expect(await readdir(recovered.directory)).toEqual([]);expect(await readdir(files.directory)).toEqual([`${original.id}-${original.hash}`]);
});
test('an unsaved replacement survives a crash while the original job still exists',async()=>{
 const d=await voice.create({...editor,jobId:randomUUID()}),segment=await voice.segment(d.id);await voice.append(d.id,segment,tone,[.5],2.5);await voice.finalize(d.id);await voice.markScheduled(d.id,d.jobId!);
 const recovered=new VoiceDrafts(directory,files,()=>[{id:d.jobId,file:{id:randomUUID()}} as any]);await recovered.ready;expect(recovered.get(d.id).file?.kind).toBe('voice');
});

test('a restored Ogg prefix and a new take survive crashes before and after finalization',async()=>{
 const originalDraft=await voice.create(editor),first=await voice.segment(originalDraft.id);
 await voice.append(originalDraft.id,first,tone,[.2,.8],2.5);await voice.finalize(originalDraft.id);
 const original=originalDraft.file!;await voice.remove(originalDraft.id,true);
 const restored=await voice.create({...editor,file:original});
 let recovered=new VoiceDrafts(directory,files);await recovered.ready;
 expect(recovered.get(restored.id)).toMatchObject({source:restored.source,duration:original.duration,file:original});
 const segment=await recovered.segment(restored.id);await recovered.append(restored.id,segment,tone,[.9],5);
 // No finalize: restart must merge the source and durable chunk prefix.
 recovered=new VoiceDrafts(directory,files);await recovered.ready;
 let d=recovered.get(restored.id);expect(d.duration).toBeGreaterThan(4.9);
 const response=await files.response(new Request(files.grant(d.file!)));
 expect(recordedOggOpus(new Uint8Array(await response.arrayBuffer())).packets.map(p=>Array.from(p))).toEqual([...webmOpus(tone).packets,...webmOpus(tone).packets].map(p=>Array.from(p)));
 recovered=new VoiceDrafts(directory,files);await recovered.ready;d=recovered.get(restored.id);
 expect(d.duration).toBeGreaterThan(4.9);expect(d.duration).toBeLessThan(5.1);
 await recovered.remove(d.id);expect(await readdir(voice.directory)).toEqual([]);
});

test('an Ogg-only journal restored without source segments preserves its audio when continued',async()=>{
 const first=await voice.create(editor),segment=await voice.segment(first.id);
 await voice.append(first.id,segment,tone,[.2],2.5);await voice.finalize(first.id);
 const file=first.file!;await voice.remove(first.id,true);
 // Recover the file-only journal shape written by the original Undo path.
 const restored=await voice.create(editor);restored.file=file;restored.duration=file.duration!;
 await voice.update(restored.id);
 const recovered=new VoiceDrafts(directory,files);await recovered.ready;
 const next=await recovered.segment(restored.id);await recovered.append(restored.id,next,tone,[.8],5);await recovered.finalize(restored.id);
 expect(recovered.get(restored.id).duration).toBeGreaterThan(4.9);
 const response=await files.response(new Request(files.grant(recovered.get(restored.id).file!)));
 expect(recordedOggOpus(new Uint8Array(await response.arrayBuffer())).packets.map(p=>Array.from(p))).toEqual([...webmOpus(tone).packets,...webmOpus(tone).packets].map(p=>Array.from(p)));
});
