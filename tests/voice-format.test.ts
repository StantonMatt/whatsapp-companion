import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { oggOpus, recordedOggOpus, opusSamples, webmOpus, voiceWaveform } from '../src/shared/voice-format';
import { scheduledFileSchema, scheduledJobSchema } from '../src/shared/scheduled-message';
import { createHash, randomUUID } from 'node:crypto';
const tone=readFileSync('tests/fixtures/voice.webm');
test('remux preserves every encoded packet and produces valid Ogg pages and duration',()=>{
 const original=webmOpus(tone),result=oggOpus([tone]);expect(result.duration).toBeGreaterThan(2.4);expect(result.duration).toBeLessThan(2.6);
 let at=0,count=0;const packets:Uint8Array[]=[];
 while(at<result.bytes.length){const b=result.bytes;expect(new TextDecoder().decode(b.subarray(at,at+4))).toBe('OggS');const flags=b[at+5],n=b[at+26],size=b.subarray(at+27,at+27+n).reduce((a,v)=>a+v,0);const data=b.slice(at+27+n,at+27+n+size);if(count>=2)packets.push(data);expect(new DataView(b.buffer).getUint32(at+18,true)).toBe(count);if(at+27+n+size===b.length)expect(flags&4).toBe(4);at+=27+n+size;count++;}
 expect(packets.map(p=>Array.from(p))).toEqual(original.packets.map(p=>Array.from(p)));
});
test('a truncated recording recovers complete blocks; resumed segments append',()=>{
 const complete=oggOpus([tone]),partial=oggOpus([tone.subarray(0,tone.length-1000)]),resumed=oggOpus([tone,tone]);
 expect(partial.duration).toBeGreaterThan(1);expect(partial.duration).toBeLessThan(complete.duration);expect(resumed.duration).toBeGreaterThan(4.9);
});
test('rejects non-WebM and non-Opus input, impossible packets and lacing',()=>{
 expect(()=>webmOpus(new Uint8Array([1,2,3]))).toThrow();expect(()=>webmOpus(new Uint8Array([0x1a,0x45,0,0]))).toThrow();expect(()=>opusSamples(new Uint8Array())).toThrow();expect(()=>opusSamples(new Uint8Array([3,63]))).toThrow();
});
test('waveform normalizes to 64 bounded bars and handles silence',()=>{expect(voiceWaveform([])).toEqual(Array(64).fill(0));const wave=voiceWaveform([0,.5,1,.2]);expect(wave).toHaveLength(64);expect(Math.max(...wave)).toBe(100);expect(Math.min(...wave)).toBe(0);});
test('voice schema requires Ogg/Opus, duration and waveform and forbids captions',()=>{
 const f={id:randomUUID(),hash:createHash('sha256').update(tone).digest('hex'),name:'Voice message.ogg',size:10,mime:'audio/ogg; codecs=opus',kind:'voice',duration:2.5,waveform:Array(64).fill(50)};
 expect(scheduledFileSchema.safeParse(f).success).toBe(true);expect(scheduledFileSchema.safeParse({...f,duration:undefined}).success).toBe(false);expect(scheduledFileSchema.safeParse({...f,mime:'audio/webm'}).success).toBe(false);
 expect(scheduledJobSchema.safeParse({id:randomUUID(),route:'local',destination:{wid:'1@c.us',kind:'direct',title:'Self'},text:'caption',file:f,due:1,createdAt:0,state:'pending',fingerprint:'test'}).success).toBe(false);
});
test('the muxer enforces 15 minutes independently of renderer timers',()=>{
 const result=oggOpus(Array(400).fill(tone));expect(result.duration).toBe(900);let at=0,last=0;while(at<result.bytes.length){last=at;const n=result.bytes[at+26],size=result.bytes.subarray(at+27,at+27+n).reduce((a,v)=>a+v,0);at+=27+n+size;}expect(result.bytes[last+5]&4).toBe(4);expect(new DataView(result.bytes.buffer).getBigUint64(last+6,true)).toBe(900n*48000n+312n);
});
test('recording activity participates in authorization snapshots',async()=>{const{emptySnapshot}=await import('../src/shared/model');const{snapshotKey,SnapshotKeys}=await import('../src/core/suggestions');const active={...emptySnapshot,recorderActive:true};expect(snapshotKey(active)).not.toBe(snapshotKey(emptySnapshot));expect(new SnapshotKeys().keys(active).snapshot).toBe(snapshotKey(active));});

test('saved Ogg prefixes retain every packet when remuxed with a new take',()=>{
 const original=oggOpus([tone]),resumed=oggOpus([tone],original.bytes);
 expect(recordedOggOpus(resumed.bytes).packets.map(p=>Array.from(p))).toEqual([...webmOpus(tone).packets,...webmOpus(tone).packets].map(p=>Array.from(p)));
 expect(resumed.duration).toBeGreaterThan(4.9);
 expect(()=>recordedOggOpus(original.bytes.subarray(0,original.bytes.length-1))).toThrow('Invalid saved recording');
 expect(()=>recordedOggOpus(tone)).toThrow('Invalid saved recording');
});
