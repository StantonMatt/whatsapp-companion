import { VOICE_MAX_SECONDS, voiceWaveform } from '../shared/voice-format';
import type { DesktopAPI } from '../shared/model';
export type RecordingView = { recording: boolean; duration: number; waveform: number[]; silent: boolean; device: string; error?: string };
// A capture belongs only to the trusted controls renderer. stop() releases the
// mic synchronously, then drains already recorded chunks to durable main IPC.
export class VoiceRecorder {
  private recorder?: MediaRecorder;
  private stream?: MediaStream;
  private context?: AudioContext;
  private timer?: ReturnType<typeof setInterval>;
  private writes: Promise<void> = Promise.resolve();
  private stopping?: Promise<void>;
  private cancelled = false;
  private peaks: number[] = [];
  private pendingPeaks: number[] = [];
  private started = 0;
  private duration: number;
  private error?: string;
  private device = 'microphone';
  constructor(private api: Pick<DesktopAPI,'voiceRecording'|'voiceChunk'>, private id: string, private base: number, private publish: (view: RecordingView) => void) { this.duration = base; }
  async start(deviceId?: string) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount:1, sampleRate:48000, ...(deviceId ? {deviceId:{exact:deviceId}} : {}) }, video:false });
      if(this.cancelled) { stream.getTracks().forEach(t=>t.stop()); return; }
      this.stream=stream; this.device=stream.getAudioTracks()[0]?.label || 'microphone';
      const result=await this.api.voiceRecording({id:this.id,phase:'segment'});
      if(!result.ok||!result.segment) throw new Error(result.error || 'Couldn’t save recording.');
      if(this.cancelled) { stream.getTracks().forEach(t=>t.stop()); return; }
      const segment=result.segment;
      const recorder=new MediaRecorder(stream,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:64000}); this.recorder=recorder;
      this.context=new AudioContext(); await this.context.resume();
      const input=this.context.createMediaStreamSource(stream), analyser=this.context.createAnalyser(); analyser.fftSize=2048; input.connect(analyser);
      const samples=new Float32Array(analyser.fftSize); this.started=performance.now();
      recorder.ondataavailable=event=>{
        if(!event.data.size) return;
        const peaks=this.pendingPeaks.splice(0), duration=this.duration;
        this.writes=this.writes.then(async()=>{const result=await this.api.voiceChunk({id:this.id,segment,bytes:new Uint8Array(await event.data.arrayBuffer()),peaks,duration});if(!result.ok)throw new Error(result.error);}).catch(error=>{this.error=error.message; void this.stop();});
      };
      stream.getAudioTracks()[0].onended=()=>{this.error='Microphone disconnected. Recording paused.';void this.stop();};
      recorder.onerror=()=>{this.error='Can’t use the microphone';void this.stop();};
      recorder.start(1000);
      this.timer=setInterval(()=>{
        this.duration=Math.min(VOICE_MAX_SECONDS,this.base+(performance.now()-this.started)/1000);
        analyser.getFloatTimeDomainData(samples); let sum=0; for(const v of samples) sum+=v*v;
        const peak=Math.min(1,Math.sqrt(sum/samples.length)); this.peaks.push(peak); this.pendingPeaks.push(peak);
        this.view(true);
        if(this.duration>=VOICE_MAX_SECONDS) void this.stop();
      },50);
      this.view(true);
    } catch(error) {
      this.error=error instanceof DOMException ? error.name==='NotFoundError'?'No microphone found':error.name==='NotAllowedError'?'Can’t use the microphone':error.message : error instanceof Error?error.message:'Can’t use the microphone';
      await this.stop();
    }
  }
  private view(recording: boolean) { this.publish({recording,duration:this.duration,waveform:voiceWaveform(this.peaks.slice(-64)),silent:this.duration-this.base>=3&&!this.peaks.some(p=>p>0.005),device:this.device,error:this.error}); }
  stop(): Promise<void> {
    if(this.stopping) return this.stopping;
    this.cancelled=true;clearInterval(this.timer);this.stream?.getTracks().forEach(t=>t.stop());void this.context?.close();
    const recorder=this.recorder;
    this.stopping=(async()=>{
      if(recorder&&recorder.state!=='inactive') await new Promise<void>(resolve=>{recorder.addEventListener('stop',()=>resolve(),{once:true});recorder.stop();});
      await this.writes;
      const result=await this.api.voiceRecording({id:this.id,phase:'finish'}); if(!result.ok&&!this.error)this.error=result.error;
      this.view(false);
    })();
    return this.stopping;
  }
}
