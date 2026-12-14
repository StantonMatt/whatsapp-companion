import { randomUUID } from 'node:crypto';
import type { State } from '../shared/model';
import { scheduledJobSchema, type ScheduleDestination, type ScheduledJob } from '../shared/scheduled-message';
import { nativeResultSchema, nativeSnapshotSchema, unavailableNative, type NativeListJob, type NativeSnapshot } from '../shared/native-scheduled';
import { nativeScheduledScript, type NativeArguments } from './native-scheduled-page';
type Host={read():State;update(change:(s:State)=>void):void;durable():boolean;execute(script:string):Promise<unknown>;enabled():boolean;connected():boolean;blocked():boolean;publish():void;fatal():void;removeFile?(job:ScheduledJob):void};
// Native messages are read from WhatsApp, never enqueued for local delivery.
// Durable intents exist only to recover uncertain/refused handoffs and files.
export class NativeScheduled {
  availability=unavailableNative();
  loggedOut=false;
  fingerprint='';
  private snapshot?:NativeSnapshot;
  private known=new Map<string,NativeListJob>();
  private owned=new Map<string,ScheduledJob>();
  private ids=new Map<string,string>();
  private sent=new Map<string,NativeListJob>();
  // After restart we know the original was sent, but not its text or send time.
  private deliveredEdits=new Set<string>();
  originalSent(id:string){return this.deliveredEdits.has(id);}
  private cancelInFlight=new Set<string>();
  private refreshing?:Promise<void>;
  busy=false;
  constructor(private host:Host){}
  private call(args:Omit<NativeArguments,'nonce'|'deadline'|'connected'> & Record<string,unknown>):Promise<unknown>{
    return this.host.execute(nativeScheduledScript({nonce:randomUUID(),...args,deadline:Date.now()+10000,connected:this.host.connected()} as NativeArguments));
  }
  get jobs():NativeListJob[]{
    if(this.loggedOut||!this.host.enabled())return [];
    const intents=this.host.read().scheduled.filter(j=>j.route==='native');
    const seen=new Set<string>();
    const items=(this.snapshot?.items??[]).map(item=>{
      const pending=intents.find(j=>j.native?.msgId===item.msgId&&j.native.cancelling);
      const owner=this.owned.get(item.msgId)??intents.find(j=>j.native?.msgId===item.msgId);
      const id=owner?.id??this.ids.get(item.msgId)??randomUUID();this.ids.set(item.msgId,id);seen.add(id);
      const job:NativeListJob={...owner,id,route:'native',destination:item.destination,text:item.text,due:item.due,createdAt:owner?.createdAt??this.known.get(item.msgId)?.createdAt??Date.now(),fingerprint:this.fingerprint,state:pending||owner?.state==='waiting-whatsapp'&&!owner.native?.settled?'waiting-whatsapp':item.failed?'failed':'pending',reason:item.failed?'WhatsApp didn’t accept it.':undefined,native:{nonce:owner?.native?.nonce??id,baseline:[],msgId:item.msgId,settled:true},nativeKind:item.kind,editable:!item.oversized&&(item.kind==='text'||Boolean(owner?.file))};
      this.known.set(item.msgId,job);return job;
    });
    return [...items,...intents.filter(j=>!seen.has(j.id)),...this.sent.values()].sort((a,b)=>a.due-b.due);
  }
  get files(){return [...this.owned.values()].flatMap(j=>j.file?[j.file]:[]);}
  async refresh(destination?:ScheduleDestination){
    if(this.refreshing)return this.refreshing;
    this.refreshing=this.readSnapshot(destination).finally(()=>{this.refreshing=undefined;});return this.refreshing;
  }
  private async readSnapshot(destination?:ScheduleDestination){
    try{
      const intents=this.host.read().scheduled.filter(j=>j.route==='native'&&j.native);
      const receipts=intents.map(j=>j.native!.nonce),enabled=this.host.enabled();
      // After a restart the edit is the only surviving link to the original.
      // Give those IDs priority within the page's 1,000-message watch limit.
      const watched=new Map<string,string>();
      for(const j of intents)if(j.native!.cancelling&&j.native!.msgId)watched.set(j.native!.msgId,j.destination.wid);
      const cancelling=[...watched.keys()];
      for(const [id,j] of this.known)if(watched.size<1000&&!watched.has(id))watched.set(id,j.destination.wid);
      // A snapshot begun before/during invocation cannot prove its receipt was lost.
      const recoverable=new Set(receipts.filter(nonce=>!this.cancelInFlight.has(nonce)));
      const parsed=nativeSnapshotSchema.safeParse(await this.call({phase:'snapshot',destination,enabled,receipts,cancelling,watched:Array.from(watched,([msgId,wid])=>({msgId,wid}))}));
      if(!parsed.success){this.availability=unavailableNative();return;}
      const snapshot=parsed.data;this.fingerprint=snapshot.fingerprint;this.availability={...snapshot.availability,connected:snapshot.availability.connected&&this.host.connected(),healthy:snapshot.availability.healthy&&!this.host.blocked()};this.loggedOut=snapshot.loggedOut;
      if(snapshot.loggedOut){this.snapshot=undefined;this.availability.connected=false;return;}
      if(!snapshot.availability.healthy)return;
      this.snapshot=snapshot;
      // Materialize IDs before reconciling/removing durable intents.
      void this.jobs;
      for(const id of snapshot.delivered){const job=this.known.get(id);if(job&&!snapshot.items.some(i=>i.msgId===id)){if(!this.sent.has(job.id)){this.sent.set(job.id,{...job,state:'sent',sentAt:Date.now()});this.host.removeFile?.(job);}this.known.delete(id);this.owned.delete(id);}}
      for(const [id,job] of this.sent)if((job.sentAt??0)<Date.now()-7*86400000)this.sent.delete(id);
      for(const job of this.host.read().scheduled.filter(j=>j.route==='native'&&j.native)){
        if(job.native!.cancelling){
          const receipt=snapshot.receipts[job.native!.nonce];
          const msgId=job.native!.msgId;
          if(!msgId)continue;
          const present=snapshot.presence[msgId],visible=snapshot.items.some(i=>i.msgId===msgId);
          const lost=enabled&&!receipt&&recoverable.has(job.native!.nonce)&&!this.cancelInFlight.has(job.native!.nonce);
          // The persisted text belongs to the replacement. Never put it in Sent.
          const delivered=watched.get(msgId)===job.destination.wid&&snapshot.delivered.includes(msgId);
          if(this.sent.has(job.id)||delivered&&!visible){
            if(!this.sent.has(job.id))this.deliveredEdits.add(job.id);
            this.dropEdit(job);
          }else if((receipt?.done&&receipt.accepted===true||lost)&&present===false&&!visible){
            this.owned.delete(msgId);this.known.delete(msgId);
            // The chat model can load later than the schedule. Keep checking
            // the original until delivery is confirmed or the user acts.
            if(lost&&job.native!.neverInvoked)continue;
            const edit=this.recovery(job,lost);
            this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);s.scheduled.push(edit);});
          }else if((receipt?.done&&receipt.accepted===false||lost)&&present===true&&visible&&!delivered){
            this.dropEdit(job);
          }
          continue;
        }
        if(job.native!.neverInvoked){if(job.state!=='failed')this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j){j.state='failed';j.native!.settled=true;j.reason='WhatsApp didn’t accept it.';}});continue;}
        const receipt=snapshot.receipts[job.native!.nonce];
        const candidates=snapshot.items.filter(i=>i.destination.wid===job.destination.wid&&!job.native!.baseline.includes(i.msgId)&&i.due===Math.floor(job.due/1000)*1000&&i.text===job.text&&i.kind===(job.file?.kind??'text'));
        // Only receipts carry authoritative IDs. A unique store match while the
        // handoff is unfinished may still be a photo scheduled on the phone.
        const authoritativeId=receipt?.msgId??job.native?.msgId;
        const item=authoritativeId?snapshot.items.find(i=>i.msgId===authoritativeId):
          (!receipt||receipt.done)&&candidates.length===1?candidates[0]:undefined;
        if(item){
          const owned={...job,state:(item.failed?'failed':receipt&&!receipt.done?'waiting-whatsapp':'pending') as ScheduledJob['state'],native:{...job.native!,msgId:item.msgId,settled:receipt?.done??true}};this.owned.set(item.msgId,owned);this.ids.set(item.msgId,job.id);
          if(receipt&&!receipt.done)continue;
          if(item.failed){this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j){j.native=owned.native;j.state='failed';j.reason='WhatsApp didn’t accept it.';}});}
          else this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);});
        }else if(candidates.length>1){
          this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j){j.state='waiting-whatsapp';j.native!.settled=false;delete j.reason;}});
        }else if(receipt?.done&&job.state!=='failed'){
          this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j){j.state='failed';j.reason='WhatsApp didn’t accept it.';j.native!.settled=true;if(receipt.msgId)j.native!.msgId=receipt.msgId;}});
        }
      }
    }catch{this.availability={...this.availability,healthy:false,connected:this.host.connected()};}
    finally{this.host.publish();}
  }
  private dropEdit(job:ScheduledJob){
    this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);});
    if(job.file&&!this.files.some(f=>f.id===job.file!.id))this.host.removeFile?.(job);
  }
  validateIntent(job:ScheduledJob){
    const {nativeKind:_kind,editable:_editable,...saved}=job as NativeListJob;
    const intent=scheduledJobSchema.parse({...saved,route:'native',state:'waiting-whatsapp',native:{nonce:randomUUID(),baseline:[]}});
    if(this.host.read().scheduled.filter(j=>j.id!==job.id).length>=200)throw Error('The scheduled message queue is full.');
    return intent;
  }
  private recovery(job:ScheduledJob,lost=false):ScheduledJob {
    const {nativeKind:_kind,editable:_editable,...saved}=job as NativeListJob;
    const native=lost?job.native!:{nonce:randomUUID(),baseline:[]};
    const reason=lost?'The original may have been sent. Check the chat before scheduling again.':'Removed from WhatsApp. Save to finish scheduling.';
    return {...saved,route:'native',state:'failed',native:{...native,settled:true,neverInvoked:true},reason};
  }
  async schedule(job:ScheduledJob,url?:string){
    if(this.busy||this.host.blocked()||!this.host.enabled())throw Error('Another scheduled operation is in progress.');
    this.validateIntent(job);
    this.busy=true;
    const previous=this.host.read().scheduled.find(j=>j.id===job.id&&j.route==='local');
    const deadline=Date.now()+10000;
    const nonce=randomUUID(),intent:ScheduledJob={...job,route:'native',state:'waiting-whatsapp',native:{nonce,neverInvoked:true,baseline:(this.snapshot?.items??[]).filter(i=>i.destination.wid===job.destination.wid).map(i=>i.msgId)}};
    try{
      this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);s.scheduled.push(intent);});
      const checkDurable=()=>{
        if(this.host.durable())return;
        this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j){if(previous)s.scheduled[s.scheduled.indexOf(j)]=previous;else {j.native!.neverInvoked=true;j.native!.settled=true;j.state='failed';j.reason='The schedule could not be saved durably.';}}});
        throw Error('The schedule could not be saved durably.');
      };
      checkDurable();
      // Persist uncertainty before invoking: a crash must never permit a local retry.
      this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j)j.native!.neverInvoked=false;});
      checkDurable();
      let result;
      try{result=nativeResultSchema.parse(await this.host.execute(nativeScheduledScript({phase:'schedule',nonce,deadline,connected:this.host.connected(),destination:job.destination,fingerprint:job.fingerprint,text:job.text,due:job.due,file:job.file,url})));}
      catch{result={outcome:'waiting' as const,invoked:true};}
      if(result.fatal)this.host.fatal();
      if(result.msgId)this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j)j.native!.msgId=result.msgId;});
      if(!result.invoked)this.host.update(s=>{const j=s.scheduled.find(j=>j.id===job.id);if(j){j.native!.neverInvoked=true;j.native!.settled=true;j.state='failed';j.reason='WhatsApp didn’t accept it.';}});
      // Reconciliation shares the operation budget and continues after the UI is released.
      const refresh=this.refresh(job.destination);
      let timer:ReturnType<typeof setTimeout>|undefined;
      try { if(Date.now()<deadline)await Promise.race([refresh,new Promise<void>(resolve=>{timer=setTimeout(resolve,deadline-Date.now());})]); }
      finally { clearTimeout(timer); }
      return this.jobs.find(j=>j.id===job.id)??intent;
    }finally{this.busy=false;this.host.publish();}
  }
  async remove(job:ScheduledJob, retainIntent=false, replacement:ScheduledJob=job){
    if(job.state==='sent'){this.sent.delete(job.id);this.host.publish();return;}
    const saved=this.host.read().scheduled.find(j=>j.id===job.id&&j.route==='native')?.native;
    if(saved?.neverInvoked&&!saved.cancelling){if(retainIntent)return;this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);});this.host.publish();return;}
    if(!this.host.connected()||this.loggedOut||!this.availability.connected)throw Error('Needs WhatsApp connected');
    await this.refresh(job.destination);
    if(!this.availability.healthy)throw Error('WhatsApp scheduling isn’t available right now.');
    const intent=this.host.read().scheduled.find(j=>j.id===job.id&&j.route==='native');
    const current=this.jobs.find(j=>j.id===job.id);
    if(current?.state==='sent'||this.originalSent(job.id))throw Error('WhatsApp already sent this message. Your changes weren’t saved.');
    if(intent?.native?.cancelling){
      const id=intent.native.msgId;
      if(!intent.native.neverInvoked||!id||!this.availability.connected||this.snapshot?.presence[id]!==false||this.snapshot.items.some(i=>i.msgId===id))throw Error('Waiting for WhatsApp to remove it. Your edit is saved; try Save again after it finishes.');
    }
    if(intent?.native?.neverInvoked){if(retainIntent)return;this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);});this.host.publish();return;}
    const msgId=current?.native?.msgId??job.native?.msgId;
    if(msgId&&!this.snapshot?.items.some(i=>i.msgId===msgId))throw Error('This scheduled message was removed in WhatsApp. Your changes weren’t saved.');
    if(intent&&!intent.native?.settled)throw Error('Waiting for WhatsApp');
    if(msgId){
      // Reserve durable recovery before invoking cancellation, including native
      // replacements. A timeout must not leave an edit with no recoverable job.
      const nonce=randomUUID();
      const restore=()=>this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);if(intent)s.scheduled.push(intent);});
      this.cancelInFlight.add(nonce);
      let result;
      try{
        if(retainIntent){
          const saved=this.validateIntent(replacement);
          this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);s.scheduled.push({...saved,id:job.id,native:{nonce,baseline:[],msgId,settled:false,cancelling:true}});});
          if(!this.host.durable()){restore();throw Error('The schedule could not be saved durably.');}
        }
        result=nativeResultSchema.parse(await this.call({phase:'cancel',nonce,destination:job.destination,fingerprint:this.fingerprint,msgId}));
      }finally{this.cancelInFlight.delete(nonce);}
      if(retainIntent&&!result.invoked)restore();
      await this.refresh(job.destination);
      if(this.sent.has(job.id))throw Error('WhatsApp already sent this message. Your changes weren’t saved.');
      if(this.host.read().scheduled.some(j=>j.id===job.id&&j.native?.cancelling))throw Error('Waiting for WhatsApp to remove it. Your edit is saved; try Save again after it finishes.');
      if(result.outcome!=='confirmed'||this.snapshot?.items.some(i=>i.msgId===msgId))throw Error('Couldn’t remove it from WhatsApp. It’s still scheduled.');
      this.owned.delete(msgId);this.known.delete(msgId);
    }
    this.host.update(s=>{s.scheduled=s.scheduled.filter(j=>j.id!==job.id);if(retainIntent)s.scheduled.push(this.recovery(replacement));});
    this.sent.delete(job.id);this.host.publish();
  }
  forgetSent(){this.sent.clear();this.deliveredEdits.clear();}
}
