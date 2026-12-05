import type { Panel } from '../shared/model';
import type { RemoteEvent } from '../shared/connector';

const icons = {
  scheduled: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  settings: '<path d="m9 3-.6 2.2-2 .9-2-.6-2 3.5 1.5 1.6v2.3L2.4 15l2 3.5 2-.6 2 .9L9 21h4l.6-2.2 2-.9 2 .6 2-3.5-1.5-1.6v-2.3l1.5-1.6-2-3.5-2 .6-2-.9L13 3z"/><circle cx="11" cy="12" r="3"/>',
  stickers: '<path d="M20 13V6a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h7zm-7 7v-4a3 3 0 0 1 3-3h4"/><path d="M7 8h.01M13 8h.01M7 12q3 3 6 0"/>',
  chat: '<path d="M4 5h16M4 12h16M4 19h16"/><circle cx="9" cy="5" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="19" r="2"/>'
};
const css = `:host{--ink:#a6aaaa;--hover:#ffffff12;--active:#103b2b;--green:#21c063}*{box-sizing:border-box}button{width:40px;height:40px;padding:9px;border:0;border-radius:50%;display:grid;place-items:center;background:transparent;color:var(--ink);cursor:pointer}button:hover{background:var(--hover)}button:focus-visible{outline:2px solid var(--green);outline-offset:2px}button[aria-pressed=true]{background:var(--active);color:var(--green)}.rail[data-count]:not([data-count="0"])::after{content:attr(data-count);position:absolute;right:-2px;top:-2px;min-width:16px;height:16px;border-radius:10px;background:var(--green);color:#062a1a;font:10px/16px system-ui}.rail[data-attention=true]::after{content:''!important;min-width:9px!important;height:9px!important;background:#f4a897!important;right:1px;top:1px}svg{width:23px;height:23px;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round}.rail{position:fixed;pointer-events:auto}.cancel{position:fixed;pointer-events:auto;width:auto;height:30px;padding:5px 12px;border-radius:16px;background:#492f20;color:#ffe2b6;font:12px system-ui}[hidden]{display:none!important}`;

// Navigation events only. No settings, credentials, or send permission enter the remote page.
export class Navigation {
  theme: 'dark' | 'light' = 'dark';
  readonly host: HTMLElement;
  readonly chatHost: HTMLElement;
  private buttons: Record<'settings' | 'stickers' | 'chat' | 'scheduled', HTMLButtonElement>;
  private cancel: HTMLButtonElement;
  private aiFeatures = false;
  private ready = false;
  private scheduledEnabled = false;
  private scheduledJobs: { wid: string; title: string; due: number; state: string }[] = [];
  private scheduledWid?: string;
  private schedulePill: HTMLButtonElement;
  private scheduleMenu: HTMLButtonElement;
  private railRoot: ShadowRoot;
  private voiceMenu: HTMLButtonElement;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private gesture?: { pointerId: number; button: HTMLElement; swallowed: boolean };
  private lastGeometry = '';
  private nativeChanged=()=>{if(this.scheduledEnabled)this.emit({type:'nativeScheduledChanged'});};
  constructor(private doc: Document, private emit: (event: RemoteEvent) => void) {
    this.host = doc.createElement('div'); this.host.id = 'companion-navigation';
    this.host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645';
    this.chatHost = doc.createElement('div'); this.chatHost.id = 'companion-chat-settings';
    this.chatHost.style.cssText = 'flex:0 0 40px;width:40px;height:40px;margin-inline:8px;align-self:center';
    const railRoot = this.host.attachShadow({ mode: 'closed' }); this.railRoot=railRoot;
    const chatRoot = this.chatHost.attachShadow({ mode: 'closed' });
    for (const root of [railRoot, chatRoot]) { const style = doc.createElement('style'); style.textContent = css; root.append(style); }
    const button = (key: keyof typeof icons, label: string) => {
      const b = doc.createElement('button'); b.title = label; b.setAttribute('aria-label', label); b.setAttribute('aria-pressed', 'false');
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg>`;
      b.addEventListener('click', e => { if (e.isTrusted) { e.stopPropagation(); this.emit({ type: 'navigate', panel: key }); } });
      (key === 'chat' ? chatRoot : railRoot).append(b); if (key !== 'chat') b.className = 'rail'; return b;
    };
    this.buttons = { scheduled: button('scheduled', 'Scheduled messages'), settings: button('settings', 'Settings'), stickers: button('stickers', 'Sticker library'), chat: button('chat', 'Chat AI settings') };
    doc.addEventListener('companion-native-scheduled-changed',this.nativeChanged);
    this.schedulePill = doc.createElement('button'); this.schedulePill.className = 'schedule-pill'; this.schedulePill.style.cssText = 'position:fixed;width:auto;height:30px;padding:4px 12px;border-radius:16px;background:var(--active);color:var(--green);font:12px system-ui;pointer-events:auto'; this.schedulePill.hidden = true;
    this.schedulePill.addEventListener('click', e => { if (e.isTrusted) this.emit({ type: 'navigate', panel: 'scheduled-chat' }); }); railRoot.append(this.schedulePill);
    this.scheduleMenu = doc.createElement('button'); this.scheduleMenu.textContent = 'Schedule message'; this.scheduleMenu.hidden = true; this.scheduleMenu.setAttribute('role','menuitem'); this.scheduleMenu.style.cssText = 'position:fixed;width:auto;border-radius:10px;padding:10px 18px;background:var(--active);color:var(--green);font:14px system-ui;pointer-events:auto';
    this.voiceMenu = doc.createElement('button'); this.voiceMenu.textContent='Schedule voice message'; this.voiceMenu.hidden=true; this.voiceMenu.setAttribute('role','menuitem'); this.voiceMenu.style.cssText=this.scheduleMenu.style.cssText; this.voiceMenu.addEventListener('click',e=>{if(e.isTrusted){this.voiceMenu.hidden=true;this.scheduleMenu.hidden=true;this.emit({type:'navigate',panel:'schedule-compose',voice:true});}}); railRoot.append(this.voiceMenu);
    this.scheduleMenu.addEventListener('click', e => { if (e.isTrusted) { this.scheduleMenu.hidden = true; this.voiceMenu.hidden = true; this.emit({ type: 'navigate', panel: 'schedule-compose' }); } }); railRoot.append(this.scheduleMenu);
    for (const type of ['contextmenu','keydown','pointerdown','pointerup','pointercancel','click']) doc.addEventListener(type, this.scheduleEntry, true);
    this.cancel = doc.createElement('button'); this.cancel.className = 'cancel'; this.cancel.textContent = 'Cancel automatic reply'; this.cancel.hidden = true;
    this.cancel.addEventListener('click', e => { if (e.isTrusted) this.emit({ type: 'cancelAuto' }); }); railRoot.append(this.cancel);
    doc.documentElement.append(this.host);
    doc.addEventListener('pointerdown', this.nativeNavigation, true);
  }
  private scheduleEntry = (event: Event) => {
    if (!event.isTrusted) return;
    const element = event.target instanceof Element ? event.target : null;
    const send = element?.closest<HTMLElement>('#main footer button') ?? element?.closest<HTMLElement>('#main footer [role=button]');
    const mic = send && (send.querySelector('[data-icon=ptt],[data-icon=wds-ic-microphone],[data-icon=wds-ic-microphone-filled]') || /^(voice message|mensaje de voz|record voice message)$/i.test(send.getAttribute('aria-label')??'')) && !this.doc.querySelector('#main footer [contenteditable=true][role=textbox]')?.textContent?.replace(/[\u200b\ufeff]/g,'');
    const valid = this.doc.querySelector('#main footer [contenteditable=true][role=textbox]') && !this.doc.querySelector('#main footer [data-testid*=quoted], #main footer [data-testid*=reply], #main footer [data-icon=audio-play]') && send && (mic || send.querySelector('[data-icon=send],[data-icon=wds-ic-send-filled]') || /^(send|enviar)$/i.test(send.getAttribute('aria-label') ?? '')) && !this.doc.querySelector('[data-testid=media-editor]');
    const open = () => { if (!send) return; const rect = send.getBoundingClientRect(); this.scheduleMenu.hidden = false; this.scheduleMenu.style.right = `${Math.max(16,this.doc.documentElement.clientWidth-rect.right)}px`; this.scheduleMenu.style.top = `${rect.top-50}px`; if(mic) { this.voiceMenu.hidden=false; this.voiceMenu.style.right=this.scheduleMenu.style.right; this.voiceMenu.style.top=`${rect.top-94}px`; this.voiceMenu.focus(); } else this.scheduleMenu.focus(); };
    if (event.type === 'click' && this.gesture?.swallowed) {
      const gesture = this.gesture; this.gesture = undefined;
      if (send === gesture.button && (event as PointerEvent).pointerId === gesture.pointerId && (event as MouseEvent).button === 0) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    }
    if (event.type === 'pointerdown') {
      if (!event.composedPath().includes(this.host)) { this.scheduleMenu.hidden = true; this.voiceMenu.hidden = true; }
      clearTimeout(this.holdTimer); this.gesture = undefined;
      if (valid && !mic && (event as PointerEvent).button === 0) {
        const gesture = { pointerId: (event as PointerEvent).pointerId, button: send!, swallowed: false }; this.gesture = gesture;
        this.holdTimer = setTimeout(() => { gesture.swallowed = true; open(); }, 500);
      }
    }
    if (event.type === 'pointercancel') { clearTimeout(this.holdTimer); this.gesture = undefined; this.scheduleMenu.hidden = true; this.voiceMenu.hidden = true; }
    if (event.type === 'pointerup' && this.gesture?.pointerId === (event as PointerEvent).pointerId) { clearTimeout(this.holdTimer); if (this.gesture.swallowed) { event.preventDefault(); event.stopImmediatePropagation(); } else this.gesture = undefined; }
    const key = event as KeyboardEvent;
    if(event.type==='keydown'&&!this.voiceMenu.hidden&&(key.key==='ArrowDown'||key.key==='ArrowUp')){event.preventDefault();event.stopImmediatePropagation();if(this.railRoot.activeElement===this.voiceMenu)this.scheduleMenu.focus();else this.voiceMenu.focus();}
    if (valid && (event.type === 'contextmenu' || event.type === 'keydown' && (key.key === 'ContextMenu' || key.key === 'F10' && key.shiftKey))) { event.preventDefault(); event.stopImmediatePropagation(); open(); }
    if (event.type === 'keydown' && key.key === 'Escape') { this.scheduleMenu.hidden = true; this.voiceMenu.hidden = true; }
  };
  scheduled(enabled: boolean, jobs: { wid: string; title: string; due: number; state: string }[], wid?: string, drafts: {wid:string;title:string;duration:number}[] = []) {
    this.scheduledEnabled = enabled; this.scheduledJobs = jobs; this.scheduledWid = wid;
    const pending = jobs.filter(j => !['sent'].includes(j.state)), attention = pending.filter(j => ['missed','unknown','failed'].includes(j.state));
    const label = `Scheduled messages${attention.length ? `, ${attention.length} need attention` : pending.length ? `, ${pending.length} scheduled` : ''}`;
    this.buttons.scheduled.setAttribute('aria-label',label); this.buttons.scheduled.title = label;
    this.buttons.scheduled.style.color = attention.length ? '#f4a897' : ''; this.buttons.scheduled.dataset.count = String(pending.length); this.buttons.scheduled.dataset.attention = String(attention.length > 0);
    const own = pending.filter(j => j.wid === wid), next = own.filter(j => ['pending','waiting-draft','waiting-whatsapp'].includes(j.state)).sort((a,b)=>a.due-b.due)[0];
    const needs = own.filter(j=>['missed','unknown','failed'].includes(j.state)).length;
    this.schedulePill.hidden = own.length === 0;
    this.schedulePill.textContent = needs ? `${needs} not sent · ${own.length-needs} scheduled` : `${own.length} scheduled${next ? ` · Next ${new Date(next.due).toLocaleString(undefined,{weekday:'short',hour:'2-digit',minute:'2-digit'})}` : ''}`;
    this.schedulePill.style.color = needs ? '#f4a897' : 'var(--green)';
    for (const old of this.doc.querySelectorAll('[data-companion-scheduled-marker]')) old.remove();
    for (const row of this.doc.querySelectorAll('#pane-side [role=row], #pane-side [role=listitem]')) {
      const titleNode = row.querySelector<HTMLElement>('[title]'); const title = titleNode?.getAttribute('title');
      const voice = drafts.filter(d=>d.title===title);
      if(titleNode&&voice.length===1&&voice[0].duration>0){const mark=this.doc.createElement('span');mark.dataset.companionScheduledMarker='';mark.textContent=`Draft: 🎤 ${Math.floor(voice[0].duration/60)}:${String(Math.floor(voice[0].duration%60)).padStart(2,'0')} `;mark.style.color='var(--green, #00a884)';titleNode.after(mark);}
      const matches = pending.filter(j => j.title === title); const ids = new Set(matches.map(j=>j.wid));
      if (titleNode && matches.length && ids.size === 1) { const mark = this.doc.createElement('span'); mark.dataset.companionScheduledMarker = ''; mark.textContent = '◷ '; mark.setAttribute('aria-label','Scheduled messages'); mark.style.color = matches.some(j=>['missed','failed','unknown'].includes(j.state)) ? '#f4a897' : 'var(--secondary, #8696a0)'; titleNode.before(mark); }
    }
    this.refresh(this.ready);
  }
  private nativeNavigation = (event: Event) => {
    if (event.isTrusted && event.target instanceof Element && event.target.closest('[data-navbar-item]')) this.emit({ type: 'navigate', panel: null });
  };
  update(panel: Panel, pending: boolean, aiFeatures = false) {
    this.aiFeatures = aiFeatures;
    if (!aiFeatures) this.chatHost.remove();
    for (const [key, b] of Object.entries(this.buttons)) b.setAttribute('aria-pressed', String(key === panel));
    this.cancel.hidden = !aiFeatures || !pending;
  }
  refresh(ready: boolean) {
    this.ready = ready;
    const items = [...this.doc.querySelectorAll<HTMLElement>('[data-navbar-item]')].map(element => element.getBoundingClientRect()).filter(rect => rect.width > 0);
    const top = items[0];
    const bottom = items.find(rect => rect.top > this.doc.documentElement.clientHeight / 2);
    const side = this.doc.querySelector('#pane-side')?.getBoundingClientRect();
    const header = this.doc.querySelector<HTMLElement>('#main header');
    const darkColor = getComputedStyle(header ?? this.doc.body).backgroundColor.match(/[\d.]+/g)?.map(Number);
    const dark = !darkColor || (darkColor[3] === 0) || darkColor.slice(0, 3).reduce((a, b) => a + b, 0) < 380;
    const editor = this.doc.querySelector('#main footer')?.getBoundingClientRect();
    // Finish all geometry/style reads before mounting controls or writing styles.
    if (header && ready && this.aiFeatures) {
      if (this.chatHost.parentElement !== header) header.insertBefore(this.chatHost, header.lastElementChild);
    } else this.chatHost.remove();
    this.theme = dark ? 'dark' : 'light';
    for (const host of [this.host, this.chatHost]) {
      host.style.setProperty('--ink', dark ? '#a6aaaa' : '#54656f');
      host.style.setProperty('--hover', dark ? '#ffffff12' : '#0000000d');
      host.style.setProperty('--active', dark ? '#103b2b' : '#d9fdd3');
    }
    const rail = Math.round(side?.left && side.left <= 100 ? side.left : top ? top.right + top.left : 64);
    const listWidth = Math.round(side?.width ?? 430);
    const y = bottom ? bottom.top - 88 : this.doc.documentElement.clientHeight - 156;
    for (const [key, offset] of [['scheduled', -44], ['stickers', 0], ['settings', 44]] as const) {
      const b = this.buttons[key]; b.hidden = !top || key === 'scheduled' && !this.scheduledEnabled && this.scheduledJobs.length === 0;
      b.style.left = `${top?.left ?? 12}px`; b.style.top = `${y + offset}px`;
    }
    this.schedulePill.style.left = `${(side?.right ?? 494) + 16}px`; this.schedulePill.style.top = `${Math.max(0,(editor?.top ?? 70)-38)}px`;
    this.cancel.style.right = '20px'; this.cancel.style.top = `${Math.max(0, (editor?.top ?? 70) - 34)}px`;
    const geometry = JSON.stringify([rail, listWidth, dark]);
    if (geometry !== this.lastGeometry) { this.lastGeometry = geometry; this.emit({ type: 'chrome', rail, listWidth, theme: dark ? 'dark' : 'light' }); }
  }
  contains(event: Event) { return event.composedPath().includes(this.host) || event.composedPath().includes(this.chatHost); }
  stop() { this.doc.removeEventListener('companion-native-scheduled-changed',this.nativeChanged); this.doc.removeEventListener('pointerdown', this.nativeNavigation, true); for (const type of ['contextmenu','keydown','pointerdown','pointerup','pointercancel','click']) this.doc.removeEventListener(type,this.scheduleEntry,true); clearTimeout(this.holdTimer); this.host.remove(); this.chatHost.remove(); }
}
