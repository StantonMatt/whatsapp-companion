import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtemp, writeFile, stat, symlink, rm, readdir, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
vi.mock('node:fs/promises',async importOriginal=>{const actual=await importOriginal<typeof import('node:fs/promises')>();return {...actual,unlink:vi.fn(actual.unlink)};});
import { unlink } from 'node:fs/promises';
import { ScheduledFiles } from '../src/main/scheduled-files';
let directory:string,files:ScheduledFiles;
beforeEach(async()=>{directory=await mkdtemp(join(tmpdir(),'scheduled-files-'));files=new ScheduledFiles(directory);});
afterEach(async()=>{files.close();vi.useRealTimers();vi.restoreAllMocks();await rm(directory,{recursive:true,force:true});});
test('copies privately, survives original deletion, streams once and deletes on discard',async()=>{const source=join(directory,'report.pdf');await writeFile(source,'disposable document');const file=await files.copy(source);await rm(source);expect(file).toMatchObject({name:'report.pdf',mime:'application/pdf',kind:'document',size:19});expect((await stat(join(files.directory,`${file.id}-${file.hash}`))).mode&0o777).toBe(0o600);const url=files.grant(file),r=await files.response(new Request(url));expect(r.status).toBe(200);expect(await r.text()).toBe('disposable document');expect((await files.response(new Request(url))).status).toBe(404);await files.remove(file);expect((await files.response(new Request(files.grant(file)))).status).toBe(404);});
test('changed bytes cannot be transferred even at the same size',async()=>{const source=join(directory,'photo.png');await writeFile(source,'first');const file=await files.copy(source);await writeFile(join(files.directory,`${file.id}-${file.hash}`),'other');expect((await files.response(new Request(files.grant(file)))).status).toBe(404);});
test('no link following or arbitrary protocol path access',async()=>{const source=join(directory,'target');await writeFile(source,'content');await symlink(source,join(directory,'link'));await expect(files.copy(join(directory,'link'))).rejects.toThrow();expect((await files.response(new Request('companion-scheduled://transfer/../../credentials.json'))).status).toBe(404);});
test('clipboard bytes are copied with bounded file metadata',async()=>{const file=await files.copyBytes(Uint8Array.from([1,2,3]),'note.txt','text/plain');expect(file).toMatchObject({name:'note.txt',mime:'text/plain',kind:'document',size:3});expect((await files.response(new Request(files.grant(file)))).status).toBe(200);await expect(files.copyBytes(new Uint8Array(),'empty','text/plain')).rejects.toThrow();});

test('startup collects orphan copies, temporary files and symlinks only inside the attachment directory',async()=>{
 const kept=await files.copyBytes(Uint8Array.of(1),'kept.txt','text/plain');const orphan=await files.copyBytes(Uint8Array.of(2),'orphan.txt','text/plain');
 const outside=join(directory,'outside.txt');await writeFile(outside,'keep outside');await writeFile(join(files.directory,'aborted.tmp'),'temp');await writeFile(join(files.directory,'aborted.input'),'temp');await symlink(outside,join(files.directory,'link'));await mkdir(join(files.directory,'nested'));await writeFile(join(files.directory,'nested','untouched'),'nested');
 await files.collect([kept]);expect((await readdir(files.directory)).sort()).toEqual([`${kept.id}-${kept.hash}`,'nested'].sort());expect((await stat(outside)).size).toBe(12);expect((await stat(join(files.directory,'nested','untouched'))).size).toBe(6);expect((await files.response(new Request(files.grant(orphan)))).status).toBe(404);
});
test('failed deletion is retried without restarting or following other paths',async()=>{
 const file=await files.copyBytes(Uint8Array.of(1),'retry.txt','text/plain');vi.useFakeTimers();
 vi.mocked(unlink).mockRejectedValueOnce(Object.assign(new Error('busy'),{code:'EBUSY'}));await files.remove(file);expect(await readdir(files.directory)).toHaveLength(1);
 await vi.advanceTimersByTimeAsync(30_000);await vi.waitFor(async()=>expect(await readdir(files.directory)).toHaveLength(0));
});
test('only audio formats WhatsApp plays inline are sent as audio',async()=>{expect(await files.copyBytes(Uint8Array.of(1),'song.mp3','audio/mpeg')).toMatchObject({kind:'audio'});expect(await files.copyBytes(Uint8Array.of(1),'take.wav','audio/wav')).toMatchObject({kind:'document'});expect(await files.copyBytes(Uint8Array.of(1),'take.flac','audio/flac')).toMatchObject({kind:'document'});});
