import { z } from 'zod';
import { scheduleDestinationSchema, scheduledFileSchema } from '../shared/scheduled-message';
const identity = { nonce:z.string().uuid(), deadline:z.number().finite(), connected:z.boolean() };
const target = { destination:scheduleDestinationSchema, fingerprint:z.string().max(200) };
export const nativeArgumentsSchema = z.discriminatedUnion('phase',[
  z.object({...identity,phase:z.literal('snapshot'),destination:scheduleDestinationSchema.optional(),receipts:z.array(z.string().uuid()).max(200),cancelling:z.array(z.string().min(1).max(300)).max(200).default([]),watched:z.array(z.object({msgId:z.string().max(300),wid:z.string().max(100)}).strict()).max(1000),enabled:z.boolean()}).strict(),
  z.object({...identity,...target,phase:z.literal('schedule'),text:z.string().max(8000),due:z.number().int().nonnegative().safe(),file:scheduledFileSchema.optional(),url:z.string().max(300).optional()}).strict(),
  z.object({...identity,...target,phase:z.literal('cancel'),msgId:z.string().min(1).max(300)}).strict()
]);
export type NativeArguments = z.infer<typeof nativeArgumentsSchema>;
// Runs only as fixed bundled main-world code. All store/decryption objects stay
// here; only this explicit display projection may cross into the main process.
export async function nativeScheduledMain(args: NativeArguments) {
  const page=window as any;
  const fallback={account:null as boolean|null,healthy:false,chat:true,media:true,connected:args.connected&&navigator.onLine,count:0,min:600,max:1209600};
  let receipt:{done:boolean;invoked:boolean;accepted?:boolean;msgId?:string}|undefined;
  let invoked=false, timer:ReturnType<typeof setTimeout>|undefined, work:Promise<unknown>|undefined, resources:any;
  const deadline=Math.min(args.deadline,Date.now()+10000);
  let expired=false;
  const check=()=>{
    if(expired||Date.now()>=deadline)throw Error('timeout');
    if(document.querySelector('[data-testid=qrcode],[data-testid=link-device]'))throw Error('logged-out');
    for(const node of document.querySelectorAll('[data-testid=account-warning],[data-testid=account-restricted],[role=alertdialog]')) {
      if(node.closest('[data-id],[role=textbox],[data-testid=msg-container]')||!(node as HTMLElement).getBoundingClientRect().height)continue;
      if(/temporarily banned|unusual activity|account.{0,35}(restricted|banned|suspended|blocked)|cuenta.{0,35}(restringida|suspendida|bloqueada|baneada)/i.test(node.textContent??''))throw Error('account-warning');
    }
  };
  let timeoutReject:(error:Error)=>void=()=>{};
  const timeout=new Promise<never>((_,reject)=>{timeoutReject=reject;});
  const wait=async<T>(value:PromiseLike<T>|T):Promise<T>=>{check();const result=await Promise.race([Promise.resolve(value),timeout]);check();return result;};
  const mod=(name:string)=>{try{return page.require(name);}catch{return undefined;}};
  const cleanResources=()=>{try{resources?.releaseAttachMediaResources?.();resources?.delete?.();}catch{/* no send retry */}};
  try {
    check();timer=setTimeout(()=>{expired=true;timeoutReject(Error('timeout'));},Math.max(1,deadline-Date.now()));
    if(typeof page.require!=='function'||!/^\d+(\.\d+){2,}$/.test(page.Debug?.VERSION??''))throw Error('shape');
    const gates=mod('WAWebScheduledMessagesGatingUtils'), available=mod('WAWebIsScheduledMessagesAvailableForChat');
    if(typeof gates?.isScheduledMessagesSenderEnabled!=='function')throw Error('shape');
    const account=gates.isScheduledMessagesSenderEnabled();if(typeof account!=='boolean')throw Error('shape');fallback.account=account;
    let time=mod('WAWebIsScheduledTimeValid');
    const load=async(name:string)=>{const resource=mod('JSResourceForInteraction');if(typeof resource!=='function')throw Error('shape');await wait(resource(name).__setRef('WAWebAttachMediaFlowLoadable').load());};
    if(typeof time!=='function'&&typeof time?.default!=='function'){await load('WAWebScheduleTimePicker.react');time=mod('WAWebIsScheduledTimeValid');}
    const validTime=typeof time==='function'?time:time?.default;
    const network=mod('WAWebNetworkStatus'),socket=mod('WAWebSocketModel')?.Socket;
    fallback.connected=fallback.connected&&network?.online!==false&&(typeof socket?.state!=='string'||socket.state==='CONNECTED');
    const store=mod('WAWebScheduledMsgStore'), table=mod('WAWebSchemaScheduledMsgRevealKey'), actions=mod('WAWebSendScheduledMsgAction'), cancel=mod('WAWebUnscheduleMsgAction'), jid=mod('WAWebWidToJid'), collections=mod('WAWebCollections'), wid=mod('WAWebWidFactory'), Cmd=mod('WAWebCmd')?.Cmd;
    const chats=collections?.Chat;
    const healthy=typeof available?.isScheduledMessagesAvailableForChat==='function'&&typeof available?.isScheduledMediaAvailableForChat==='function'&&typeof store?.getScheduledMsgDataForChat==='function'&&typeof store?.getScheduledMessageCount==='function'&&typeof table?.getScheduledMsgRevealKeyTable==='function'&&typeof actions?.sendScheduledTextMsgToChat==='function'&&typeof actions?.sendScheduledMediaMsgToChat==='function'&&typeof cancel?.unscheduleMsgAction==='function'&&typeof validTime==='function'&&typeof gates.getScheduledMessagesMinDurationSeconds==='function'&&typeof gates.getScheduledMessagesMaxDurationSeconds==='function'&&typeof jid?.widToChatJid==='function'&&typeof chats?.get==='function'&&typeof wid?.createWid==='function'&&typeof Cmd?.on==='function'&&typeof Cmd?.off==='function';
    if(!healthy)throw Error('shape');
    const min=gates.getScheduledMessagesMinDurationSeconds(),max=gates.getScheduledMessagesMaxDurationSeconds();
    if(!Number.isFinite(min)||min<=0||!Number.isFinite(max)||max<min)throw Error('shape');
    const chat=args.destination?chats.get(wid.createWid(args.destination.wid)):undefined;
    if(args.destination&&(!chat||chat.id?.toString()!==args.destination.wid||!wid.createWid(args.destination.wid).equals(chat.id)))throw Error('chat');
    const chatJid=chat?jid.widToChatJid(chat.id):undefined;
    const availability={account,healthy:true,chat:chat?Boolean(available.isScheduledMessagesAvailableForChat(chat)):true,media:chat?Boolean(available.isScheduledMediaAvailableForChat(chat)):true,connected:fallback.connected,count:chat?await wait(store.getScheduledMessageCount(chatJid)):0,min,max};
    if(args.phase==='snapshot') {
      // Event payloads never leave the page. They only request a fresh read.
      const previous=page.__companionNativeObserver;
      if(previous&&(!args.enabled||previous.cmd!==Cmd)){previous.cmd.off('scheduled_msg_changed_from_bridge',previous.hint);previous.cmd.off('scheduled_msg_revealed_from_bridge',previous.hint);delete page.__companionNativeObserver;}
      if(args.enabled&&!page.__companionNativeObserver){const hint=()=>document.dispatchEvent(new Event('companion-native-scheduled-changed'));Cmd.on('scheduled_msg_changed_from_bridge',hint);Cmd.on('scheduled_msg_revealed_from_bridge',hint);page.__companionNativeObserver={cmd:Cmd,hint};}
      const receipts:Record<string,{done:boolean;accepted?:boolean;msgId?:string;invoked:boolean}>={};
      for(const nonce of args.receipts){const r=page.__companionNativeReceipts?.[nonce];if(r)receipts[nonce]={done:r.done,invoked:r.invoked,...(typeof r.accepted==='boolean'?{accepted:r.accepted}:{}),...(typeof r.msgId==='string'?{msgId:r.msgId}:{})};}
      if(!args.enabled)return {availability,fingerprint:`scheduled-local-v1|${page.Debug.VERSION}`,loggedOut:false,items:[],delivered:[],receipts,presence:{}};
      // Never serialize the raw reveal-key table. Extract chat IDs in memory.
      const rows:any[]=await wait(table.getScheduledMsgRevealKeyTable().all());
      // Real reveal-key rows carry the original msgId. Presence must not depend
      // on loaded Chat models or decryptable display data; export only booleans.
      const incomplete=args.cancelling.length&&rows.some(r=>typeof r?.msgId!=='string'||!r.msgId||r.msgId.length>300);
      const presence=incomplete?{}:Object.fromEntries(args.cancelling.map(msgId=>[msgId,rows.some(r=>r.msgId===msgId)]));
      const ids=[...new Set(rows.filter(r=>(r?.status==='PENDING'||r?.status==='FAILED')&&r.scheduledTimestampS>0&&r.isAssociationChild!==true).map(r=>r.chatId))];
      const items:any[]=[];
      for(const id of ids){
        const model=chats.get(id)??chats.get(wid.createWid(id));if(!model)continue;
        const idString=model.id.toString(),title=String(model.formattedTitle??model.name??model.contact?.name??'').slice(0,1024);
        if(!/^\d+(?:-\d+)?@(c\.us|s\.whatsapp\.net|g\.us|lid)$/.test(idString)||!title)continue;
        for(const item of await wait<any[]>(store.getScheduledMsgDataForChat(id))){
          const data=item.msgData,kind=data?.type==='chat'?'text':data?.type;
          if(!['text','image','video'].includes(kind)||typeof item.msgId!=='string'||item.msgId.length>300)continue;
          const text=String(kind==='text'?data.body??'':data.caption??'');
          items.push({msgId:item.msgId,destination:{wid:idString,title,kind:idString.endsWith('@g.us')?'group':'direct'},text:text.slice(0,8000),oversized:text.length>8000,due:Math.floor(item.scheduledTimestampS*1000),kind,failed:item.status==='FAILED'});
        }
      }
      const delivered:string[]=[];
      for(const watched of args.watched){
        const model=collections.Msg?.get(watched.msgId);
        // Synthetic drawer models and reveal/removal alone cannot prove delivery.
        if(model?.id?.toString()===watched.msgId&&model.id.fromMe===true&&model.id.remote?.toString()===watched.wid&&model.to?.toString()===watched.wid&&model.ack>=1&&model.isScheduledMsg!==true)delivered.push(watched.msgId);
      }
      return {availability,fingerprint:`scheduled-local-v1|${page.Debug.VERSION}`,loggedOut:false,items,delivered,receipts,presence};
    }
    if(args.fingerprint!==`scheduled-local-v1|${page.Debug.VERSION}`)throw Error('shape');
    if(!availability.connected)throw Error('offline');
    if(page.__whatsappCompanionScheduledInFlight||page.__whatsappCompanionDirectStickerInFlight)throw Error('busy');
    page.__whatsappCompanionScheduledInFlight=args.nonce;
    if(args.phase==='cancel') {
      const existing:any[]=await wait(store.getScheduledMsgDataForChat(chatJid));
      if(!existing.some(x=>x.msgId===args.msgId))return {outcome:'refused',invoked:false};
      const recorded={done:false,invoked:true,accepted:undefined as boolean|undefined};receipt=recorded;
      page.__companionNativeReceipts??={};page.__companionNativeReceipts[args.nonce]=recorded;
      invoked=true;
      work=Promise.resolve(cancel.unscheduleMsgAction(chatJid,args.msgId)).then(()=>{recorded.done=true;recorded.accepted=true;},()=>{recorded.done=true;recorded.accepted=false;});
      await wait(work);
      const remaining:any[]=await wait(store.getScheduledMsgDataForChat(chatJid));
      return {outcome:remaining.some(x=>x.msgId===args.msgId)?'waiting':'confirmed',invoked:true};
    }
    if(!account||!availability.chat||args.file&&!availability.media||availability.count>=30)throw Error('unavailable');
    const timestamp=Math.floor(args.due/1000),now=Math.floor(Date.now()/1000);
    if(timestamp-Math.floor(now/60)*60<min||timestamp-now>max||!validTime(timestamp,now))throw Error('time');
    if(args.file&&!['image','video'].includes(args.file.kind)||!args.file&&!args.text.trim())throw Error('content');
    if(args.file){
      if(!args.url||!/^companion-scheduled:\/\/transfer\/[a-f0-9-]{36}$/.test(args.url))throw Error('file');
      const response=await wait(fetch(args.url));if(!response.ok)throw Error('file');const bytes=await wait(response.arrayBuffer());
      if(bytes.byteLength!==args.file.size)throw Error('file');const digest=new Uint8Array(await wait(crypto.subtle.digest('SHA-256',bytes)));
      if([...digest].map(b=>b.toString(16).padStart(2,'0')).join('')!==args.file.hash)throw Error('file');
      let M=mod('WAWebAttachMediaCollection');if(typeof M!=='function'&&typeof M?.default!=='function'){await load('WAWebAttachMediaFlow.react');M=mod('WAWebAttachMediaCollection');}const Collection=typeof M==='function'?M:M?.default;if(typeof Collection!=='function')throw Error('shape');
      resources=new Collection({chatParticipantCount:1});await wait(resources.processAttachmentsForChat([{file:new File([bytes],args.file.name,{type:args.file.mime})}],undefined,chat));
    }
    check();
    // Recheck mutable native gates immediately before invocation, without props overrides.
    if(!gates.isScheduledMessagesSenderEnabled()||!available.isScheduledMessagesAvailableForChat(chat)||args.file&&!available.isScheduledMediaAvailableForChat(chat)||await wait<number>(store.getScheduledMessageCount(chatJid))>=30||!validTime(timestamp,Math.floor(Date.now()/1000)))throw Error('unavailable');
    const recorded={done:false,invoked:false,accepted:undefined as boolean|undefined,msgId:undefined as string|undefined};receipt=recorded;
    page.__companionNativeReceipts??={};page.__companionNativeReceipts[args.nonce]=recorded;
    let media:any;
    if(args.file){media=resources.getModelsArray()?.[0];if(!media||media.type!==args.file.kind||media.state!=='ready'||typeof media.sendToChat!=='function')throw Error('shape');media.caption=args.text;}
    check();invoked=true;recorded.invoked=true;
    // Callback must never throw: native acceptance precedes the callback.
    const onScheduled=(key:any)=>{try{const id=key?.toString?.();if(typeof id==='string'&&id.length<=300)recorded.msgId=id;}catch{/* reconcile store */}};
    work=Promise.resolve(args.file?actions.sendScheduledMediaMsgToChat({chat,medias:[{media,mentionedJidList:[],groupMentions:[]}],opts:{},scheduledTimestampS:timestamp}):actions.sendScheduledTextMsgToChat({chat,text:args.text,scheduledTimestampS:timestamp,onScheduled})).then(value=>{recorded.accepted=args.file?undefined:value===true;recorded.done=true;},()=>{recorded.accepted=false;recorded.done=true;});
    await wait(work);
    return {outcome:recorded.accepted===false?'refused':'waiting',invoked:true,...(recorded.msgId?{msgId:recorded.msgId}:{})};
  } catch(error) {
    if(invoked&&receipt&&!work){receipt.done=true;receipt.accepted=false;}
    if(args.phase==='snapshot')return {availability:fallback,fingerprint:'',loggedOut:error instanceof Error&&error.message==='logged-out',items:[],delivered:[],receipts:{},presence:{}};
    return {outcome:invoked?'waiting':'refused',invoked,fatal:error instanceof Error&&['account-warning','logged-out'].includes(error.message)};
  } finally {
    clearTimeout(timer);
    const release=()=>{cleanResources();if(page.__whatsappCompanionScheduledInFlight===args.nonce)delete page.__whatsappCompanionScheduledInFlight;};
    if(work)void work.then(release,release);else release();
  }
}
export function nativeScheduledScript(raw:NativeArguments){const args=nativeArgumentsSchema.parse(raw);return `(${nativeScheduledMain.toString()})(${JSON.stringify(args)})`;}
