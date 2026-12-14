import {afterEach,beforeEach,expect,test,vi} from 'vitest';
// @ts-expect-error no jsdom typings
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {randomUUID,createHash,webcrypto} from 'node:crypto';
import {File as NodeFile} from 'node:buffer';
import {nativeScheduledScript,type NativeArguments} from '../src/main/native-scheduled-page';
let dom:any,page:any;
const destination={wid:'123456@c.us',title:'Alex',kind:'direct' as const};
const base=()=>({nonce:randomUUID(),deadline:Date.now()+3000,connected:true});
const call=(args:NativeArguments)=>page.eval(nativeScheduledScript(args));
const snapshot=(extra:Partial<NativeArguments>={})=>call({...base(),phase:'snapshot',destination,enabled:true,receipts:[],watched:[],...extra} as NativeArguments);
const schedule=()=>({...base(),phase:'schedule' as const,destination,fingerprint:'scheduled-local-v1|2.3000.1030000000',text:'Native fixture text',due:Math.floor((Date.now()+3600000)/1000)*1000});
beforeEach(()=>{dom=new JSDOM(readFileSync('tests/fixtures/whatsapp.html','utf8'),{runScripts:'dangerously',url:'https://web.whatsapp.com/'});page=dom.window;page.fixtureNativeEnabled=true;page.File=NodeFile;page.Blob=Blob;Object.defineProperty(page,'crypto',{value:webcrypto});});
afterEach(()=>{dom.window.close();vi.restoreAllMocks();});
test('text uses native scheduler and original ID, no ordinary send or flag writes',async()=>{
 const arg=schedule();expect(await call(arg)).toMatchObject({outcome:'waiting',invoked:true,msgId:expect.stringContaining('native')});
 const result=await snapshot({receipts:[arg.nonce]});expect(result.availability).toMatchObject({account:true,healthy:true,count:1});expect(result.items[0]).toMatchObject({text:arg.text,kind:'text',msgId:page.fixtureNativeItems[0].msgId});expect(result.receipts[arg.nonce]).toMatchObject({done:true,accepted:true,invoked:true});expect(page.fixtureScheduledSent).toHaveLength(0);expect(JSON.stringify(result)).not.toContain('SECRET');
});
test('one prepared AttachMedia model receives caption, and undefined needs reconciliation',async()=>{
 const arg=schedule(),bytes=Buffer.from('photo');page.fetch=async()=>new Response(bytes);
 const media=vi.spyOn(page.require('WAWebSendScheduledMsgAction'),'sendScheduledMediaMsgToChat');
 expect(await call({...arg,file:{id:randomUUID(),hash:createHash('sha256').update(bytes).digest('hex'),name:'photo.png',mime:'image/png',size:bytes.length,kind:'image'},url:`companion-scheduled://transfer/${randomUUID()}`})).toMatchObject({outcome:'waiting',invoked:true});
 expect(media.mock.calls[0][0]).toMatchObject({medias:[{media:{id:'fixture-media',type:'image',state:'ready',caption:arg.text},mentionedJidList:[],groupMentions:[]}],opts:{}});
 expect((await snapshot()).items[0]).toMatchObject({kind:'image',text:arg.text});
});
test.each(['document','voice','audio'] as const)('unsupported %s is refused before invoking',async kind=>{
 const bytes=Buffer.from('data');expect(await call({...schedule(),file:{id:randomUUID(),hash:createHash('sha256').update(bytes).digest('hex'),name:'file',mime:kind==='voice'?'audio/ogg; codecs=opus':'text/plain',size:bytes.length,kind,...(kind==='voice'?{duration:2,waveform:Array(64).fill(1)}:{})}})).toMatchObject({outcome:'refused',invoked:false});expect(page.fixtureNativeItems).toHaveLength(0);
});
test.each(['short','long','disabled','unsupported','media','offline','shape','fingerprint','limit'] as const)('gates %s never force or spoof WhatsApp',async condition=>{
 const arg=schedule();if(condition==='short')arg.due=Math.floor(Date.now()/60000)*60000+599000;if(condition==='long')arg.due=Date.now()+15*86400000;if(condition==='disabled')page.fixtureNativeEnabled=false;if(condition==='unsupported')page.fixtureNativeUnsupportedChat=true;if(condition==='offline')arg.connected=false;if(condition==='shape')page.fixtureDirectShapeMismatch=true;if(condition==='fingerprint')arg.fingerprint='old';
 if(condition==='limit')for(let i=0;i<30;i++)page.fixtureNativeItems.push({chatId:destination.wid,status:'PENDING',scheduledTimestampS:arg.due/1000});
 if(condition==='media')return; // media-specific coverage below
 const before=page.fixtureNativeItems.length;expect(await call(arg)).toMatchObject({outcome:'refused',invoked:false});expect(page.fixtureNativeItems).toHaveLength(before);
});
test('cancel uses original msgId and verifies removal; failure retains schedule',async()=>{
 const arg=schedule();await call(arg);const item=(await snapshot()).items[0];page.fixtureNativeCancelReject=true;
 expect(await call({...base(),phase:'cancel',destination,fingerprint:arg.fingerprint,msgId:item.msgId})).toMatchObject({outcome:'waiting'});expect((await snapshot()).items).toHaveLength(1);
 page.fixtureNativeCancelReject=false;expect(await call({...base(),phase:'cancel',destination,fingerprint:arg.fingerprint,msgId:item.msgId})).toMatchObject({outcome:'confirmed'});expect((await snapshot()).items).toHaveLength(0);
});
test('removal events are hints, never delivery receipts, and bridge detaches',async()=>{
 const hint=vi.fn();page.document.addEventListener('companion-native-scheduled-changed',hint);await snapshot();const arg=schedule();await call(arg);expect(hint).toHaveBeenCalled();const msgId=page.fixtureNativeItems[0].msgId;
 await call({...base(),phase:'cancel',destination,fingerprint:arg.fingerprint,msgId});expect((await snapshot({watched:[{msgId,wid:destination.wid}]})).delivered).toHaveLength(0);
 await snapshot({enabled:false});expect(page.__companionNativeObserver).toBeUndefined();
});
test('actual outgoing chat message confirms delivery',async()=>{const arg=schedule();await call(arg);const msgId=page.fixtureNativeItems[0].msgId;page.fixtureNativeDeliver(msgId);expect((await snapshot({watched:[{msgId,wid:destination.wid}]})).delivered).toEqual([msgId]);});
test('timeout keeps native exclusivity until late result; no second call',async()=>{
 page.fixtureNativeDelay=100;const arg={...schedule(),deadline:Date.now()+30};expect(await call(arg)).toMatchObject({outcome:'waiting',invoked:true});expect(page.__whatsappCompanionScheduledInFlight).toBe(arg.nonce);
 expect(await call(schedule())).toMatchObject({outcome:'refused',invoked:false});await new Promise(r=>setTimeout(r,120));expect(page.fixtureNativeItems).toHaveLength(1);expect(page.__whatsappCompanionScheduledInFlight).toBeUndefined();expect((await snapshot({receipts:[arg.nonce]})).receipts[arg.nonce]).toMatchObject({done:true,accepted:true});
});
test('logged-out hides native items and account warning stops before native call',async()=>{
 const arg=schedule();await call(arg);page.document.body.insertAdjacentHTML('beforeend','<div data-testid="qrcode"></div>');expect(await snapshot()).toMatchObject({loggedOut:true,items:[]});expect(await call(schedule())).toMatchObject({invoked:false,fatal:true});
});

test('lazy native validator loads through the fixed native resource and supports direct function exports',async()=>{
 const original=page.require,valid=original('WAWebIsScheduledTimeValid').default;let loaded=false;const load=vi.fn(async()=>{loaded=true;});page.require=(name:string)=>name==='WAWebIsScheduledTimeValid'?(loaded?valid:undefined):name==='JSResourceForInteraction'?()=>({__setRef:()=>({load})}):original(name);
 expect((await snapshot()).availability.healthy).toBe(true);expect(load).toHaveBeenCalledOnce();expect(await call(schedule())).toMatchObject({invoked:true});
});
test('WhatsApp socket disconnection routes offline even with navigator online',async()=>{page.fixtureNativeConnected=false;expect((await snapshot()).availability.connected).toBe(false);expect(await call(schedule())).toMatchObject({invoked:false,outcome:'refused'});});

test('synchronous native rejection records settlement so reconciliation can refuse safely',async()=>{const arg=schedule();vi.spyOn(page.require('WAWebSendScheduledMsgAction'),'sendScheduledTextMsgToChat').mockImplementation(()=>{throw Error('Native failure');});expect(await call(arg)).toMatchObject({outcome:'waiting',invoked:true});expect((await snapshot({receipts:[arg.nonce]})).receipts[arg.nonce]).toMatchObject({done:true,accepted:false});});

test('native invocation accepts the current-minute lower bound without rolling 600-second rejection',async()=>{
 const minute=Math.floor(Date.now()/60000)*60000;
 vi.spyOn(Date,'now').mockReturnValue(minute+59000);page.Date.now=Date.now;
 expect(await call({...schedule(),due:minute+600000})).toMatchObject({invoked:true});
});
test('oversized native text is projected as a bounded non-editable preview',async()=>{
 page.fixtureNativeItems.push({msgId:'oversized-text',chatId:destination.wid,status:'PENDING',scheduledTimestampS:Math.floor(Date.now()/1000)+3600,type:'chat',text:'x'.repeat(8001)});
 const item=(await snapshot()).items[0];expect(item.text).toHaveLength(8000);expect(item.oversized).toBe(true);
});
test('cancellation presence uses real reveal-key row IDs even without display data and exports no records',async()=>{
 await call(schedule());const msgId=page.fixtureNativeItems[0].msgId;
 vi.spyOn(page.require('WAWebCollections').Chat,'get').mockReturnValue(undefined);
 const result=await snapshot({destination:undefined,cancelling:[msgId,'missing-original']});
 expect(result.availability.healthy).toBe(true);expect(result.items).toEqual([]);expect(result.presence).toEqual({[msgId]:true,'missing-original':false});expect(JSON.stringify(result)).not.toContain('SECRET');expect(JSON.stringify(result)).not.toContain('revealKey');
});
test.each(['disabled','failed read','incomplete rows'])('cancellation presence stays unknown with %s',async condition=>{
 await call(schedule());const msgId=page.fixtureNativeItems[0].msgId;
 if(condition==='failed read')vi.spyOn(page.require('WAWebSchemaScheduledMsgRevealKey'),'getScheduledMsgRevealKeyTable').mockReturnValue({all:async()=>{throw Error('Store unavailable');}});
 if(condition==='incomplete rows')vi.spyOn(page.require('WAWebSchemaScheduledMsgRevealKey'),'getScheduledMsgRevealKeyTable').mockReturnValue({all:async()=>[{chatId:destination.wid,status:'PENDING',scheduledTimestampS:Date.now()/1000+3600,revealKey:'SECRET_MUST_NOT_CROSS_IPC'}]});
 const result=await snapshot({cancelling:[msgId],enabled:condition!=='disabled'});expect(result.presence).toEqual({});expect(JSON.stringify(result)).not.toContain('SECRET');
 if(condition==='incomplete rows'){
  expect(result.availability.healthy).toBe(true);
  expect(result.items.map((item:any)=>item.msgId)).toEqual([msgId]);
 }
});
