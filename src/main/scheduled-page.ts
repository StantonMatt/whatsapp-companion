import { readChatTitle } from '../shared/chat-title';
import { scheduleArgumentsSchema, type ScheduleArguments } from '../shared/scheduled-message';
import { readDraft, composerProvablyEmpty } from '../connector/draft';
// Fixed bundled code only. There is no page-callable scheduling or desktop API.
export async function scheduledMain(readTitle: typeof readChatTitle, empty: typeof composerProvablyEmpty, draftReader: typeof readDraft, args: ScheduleArguments) {
  const page = window as any;
  let invoked = false, expired = false, timer: ReturnType<typeof setTimeout> | undefined, original: any, target: any, Cmd: any, chats: any;
  let outstanding: Promise<unknown> | undefined, settled = false;
  let ownToken = false, code = 'Couldn’t find this chat';
  const deadline = Math.min(args.deadline, Date.now() + 30_000);
  const check = () => {
    if (expired || Date.now() >= deadline) throw new Error('timeout');
    if (args.phase === 'send') {
      if (document.querySelector('[data-testid=qrcode], [data-testid=link-device]')) fail('logged-out');
      for (const node of document.querySelectorAll('[data-testid=account-warning], [data-testid=account-restricted], [role=alertdialog]')) {
        if (node.closest('[data-id], [role=textbox], [data-testid=msg-container]') || !(node as HTMLElement).getBoundingClientRect().height) continue;
        if (/(?:temporarily banned|unusual activity|account.{0,35}(?:restricted|banned|suspended|blocked)|cuenta.{0,35}(?:restringida|suspendida|bloqueada|baneada))/i.test(node.textContent ?? '')) fail('account-warning');
      }
    }
  };
  const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  let rejectDeadline: ((error: Error) => void) | undefined;
  const timeout = new Promise<never>((_, reject) => { rejectDeadline = reject; });
  const wait = async <T>(value: T | PromiseLike<T>): Promise<T> => { check(); const result = await Promise.race([Promise.resolve(value), timeout]); check(); return result; };
  const fail = (reason: string): never => { code = reason; throw new Error(reason); };
  try {
    check();
    timer = setTimeout(() => { expired = true; rejectDeadline?.(new Error('timeout')); }, Math.max(1, deadline - Date.now()));
    if (typeof page.require !== 'function' || !/^\d+(\.\d+){2,}$/.test(page.Debug?.VERSION ?? '')) fail('whatsapp-changed');
    const mod = (name: string) => { try { return page.require(name); } catch { return null; } };
    if (args.phase === 'probe') {
      const props = mod('WAWebABProps'), gates = mod('WAWebIsScheduledMessagesSenderEnabled') ?? mod('WAWebScheduledMessagesGatingUtils');
      const flag = (name: string) => { try {
        if (typeof props?.getABPropConfigValue === 'function') return props.getABPropConfigValue(name);
        if (typeof props?.getABProp === 'function') return props.getABProp(name);
        return typeof props?.[name] === 'function' ? props[name]() : props?.[name] ?? null;
      } catch { return null; } };
      const action = mod('WAWebSendScheduledMsgAction'), available = mod('WAWebIsScheduledMessagesAvailableForChat');
      const signature = (f: any) => typeof f === 'function' ? { arity: f.length, source: f.toString().slice(0,1800) } : null;
      let enabled = null; try { if (typeof gates?.isScheduledMessagesSenderEnabled === 'function') enabled = gates.isScheduledMessagesSenderEnabled(); } catch { /* read-only optional probe */ }
      return { textEnabled: flag('scheduled_messages_sender_enabled'), mediaEnabled: flag('scheduled_messages_photo_video_sender_enabled'), enabled,
        text: signature(action?.sendScheduledTextMsgToChat), media: signature(action?.sendScheduledMediaMsgToChat),
        available: signature(available?.isScheduledMessagesAvailableForChat), mediaAvailable: signature(available?.isScheduledMediaAvailableForChat) };
    }
    if (page.__whatsappCompanionScheduledInFlight || page.__whatsappCompanionDirectStickerInFlight) fail('Another send is in progress');
    page.__whatsappCompanionScheduledInFlight = args.nonce; ownToken = true;
    const Collections = mod('WAWebCollections'), Wid = mod('WAWebWidFactory'); chats = Collections?.Chat;
    if (typeof chats?.get !== 'function' || typeof Collections?.Msg?.get !== 'function' || typeof Wid?.createWid !== 'function' || !(typeof chats.getActive === 'function' || typeof chats.active === 'function' || typeof chats.getModelsArray === 'function' || Array.isArray(chats.models))) fail('whatsapp-changed');
    const active = () => {
      let result = typeof chats.getActive === 'function' ? chats.getActive() : typeof chats.active === 'function' ? chats.active() : (typeof chats.getModelsArray === 'function' ? chats.getModelsArray() : chats.models)?.filter((c: any) => c.active === true);
      if (Array.isArray(result)) result = result.length === 1 ? result[0] : null;
      return result;
    };
    const serialized = (chat: any) => {
      const wid = chat?.id?.toString?.();
      if (typeof wid !== 'string' || !/^\d+(?:-\d+)?@(c\.us|s\.whatsapp\.net|g\.us|lid)$/.test(wid) || !Wid.createWid(wid)?.equals(chat.id) || chats.get(chat.id) !== chat) fail('Couldn’t find this chat');
      return wid as string;
    };
    const title = (chat: any) => {
      const visible = readTitle(document.querySelector('#main header [data-testid="conversation-info-header-chat-title"]'));
      const titles = [chat?.formattedTitle, chat?.name, chat?.contact?.name, chat?.groupMetadata?.subject].filter(t => typeof t === 'string').map(t => readTitle(t));
      if (!visible || !titles.includes(visible)) fail('Couldn’t find this chat'); return visible;
    };
    const fingerprint = `scheduled-local-v1|${page.Debug.VERSION}`;
    original = active();
    if (args.phase === 'resolve') {
      if (original?.composeQuotedMsg || !document.querySelector('#main footer [contenteditable=true][role=textbox]') || document.querySelector('#main footer [data-testid*=quoted], #main footer [data-testid*=reply], #main footer [data-icon=audio-play]')) fail('This message type can’t be scheduled');
      const wid = serialized(original), name = title(original);
      const editor = document.querySelector<HTMLElement>('#main footer [contenteditable=true][role=textbox]')!;
      const draft = draftReader(editor);
      if (draft.length > 8000 || draft.includes('\ufffc') || editor.querySelector('[data-mention],.mention,[data-testid*=mention],[contenteditable=false]:not(img)')) fail('This draft can’t be scheduled');
      return { destination: { wid, title: name, kind: wid.endsWith('@g.us') ? 'group' : 'direct' }, fingerprint, draft };
    }
    if (fingerprint !== args.fingerprint) fail('whatsapp-changed');
    if (args.phase === 'draft') {
      const editor = document.querySelector<HTMLElement>('#main footer [contenteditable=true][role=textbox]');
      const assertDraft = () => { check(); if (!editor?.isConnected || active() !== original || serialized(original) !== args.destination.wid || title(original) !== args.destination.title || draftReader(editor) !== args.expected) fail('The draft changed'); };
      assertDraft(); editor!.focus(); assertDraft();
      const range = document.createRange(); range.selectNodeContents(editor!); const selection = document.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
      // Lexical reconciles DOM selection asynchronously (the existing draft
      // replacement route uses the same wait). A same-turn execCommand can
      // return true and then be reverted by WhatsApp.
      await wait(pause(50)); assertDraft();
      if (!selection || selection.rangeCount !== 1 || !editor!.contains(selection.anchorNode) || !editor!.contains(selection.focusNode)) fail('The draft changed');
      const selected = document.createElement('div'); selected.append(selection!.getRangeAt(0).cloneContents());
      if (draftReader(selected) !== args.expected) fail('The draft changed');
      if (!document.execCommand('insertText', false, args.text)) fail('The draft couldn’t be updated');
      await wait(pause(50));
      if (active() !== original || serialized(original) !== args.destination.wid || title(original) !== args.destination.title || draftReader(editor!) !== args.text) fail('The draft couldn’t be updated');
      return { outcome: 'not-sent', code: 'draft-updated' };
    }
    Cmd = mod('WAWebCmd')?.Cmd;
    if (typeof Cmd?.openChatBottom !== 'function') fail('whatsapp-changed');
    target = chats.get(args.destination.wid) ?? chats.get(Wid.createWid(args.destination.wid));
    if (!target) {
      const find = mod('WAWebFindChatAction')?.findExistingChat;
      if (typeof find === 'function') { const found: any = await wait(find(Wid.createWid(args.destination.wid))); target = found?.chat ?? found; }
    }
    if (!target || serialized(target) !== args.destination.wid) fail('Couldn’t find this chat');
    const assert = () => { check(); if (active() !== target || serialized(target) !== args.destination.wid || title(target) !== args.destination.title) fail('Couldn’t find this chat'); };
    if (active() !== target) await wait(Cmd.openChatBottom({ chat: target, chatEntryPoint: 'web' }));
    for (let i = 0; i < 40; i++) {
      check(); if (active() === target && readTitle(document.querySelector('#main header [data-testid="conversation-info-header-chat-title"]')) === args.destination.title) break;
      await wait(pause(50));
    }
    assert();
    if (args.phase === 'open') { original = undefined; return { outcome: 'not-sent', code: 'opened' }; }
    const editor = () => document.querySelector<HTMLElement>('#main footer [contenteditable="true"][role="textbox"], #main footer [contenteditable="true"][data-lexical-editor]');
    const draft = () => { if (!empty(editor(), false) || target?.composeQuotedMsg || document.querySelector('[data-testid=media-editor]') || target?.composeContents?.text || target?.draft?.body) fail('draft'); };
    draft();
    let pending: any, createdKey: any;
    const onMsgKeyCreated = (key: any) => { if (key?.fromMe === true && key.remote?.equals(target.id)) createdKey = key; };
    if (!args.file) {
      const Send = mod('WAWebSendTextMsgChatAction');
      if (typeof Send?.sendTextMsgToChat !== 'function' || !args.text.trim()) fail('whatsapp-changed');
      assert(); draft(); code = 'send-error'; invoked = true;
      pending = Send.sendTextMsgToChat(target, args.text, { onMsgKeyCreated });
    } else {
      const missing = args.file.kind === 'voice' ? 'The recording is missing' : 'The attached file is missing';
      if (!args.url || !/^companion-scheduled:\/\/transfer\/[a-f0-9-]{36}$/.test(args.url)) fail(missing);
      let response: Response;
      try { response = await wait(fetch(args.url!)); } catch { fail(missing); }
      if (!response!.ok) fail(missing);
      const bytes = await wait(response!.arrayBuffer());
      if (bytes.byteLength !== args.file.size || bytes.byteLength > 100 * 1024 * 1024) fail(missing);
      const digest = new Uint8Array(await wait(crypto.subtle.digest('SHA-256', bytes)));
      if ([...digest].map(b => b.toString(16).padStart(2,'0')).join('') !== args.file.hash) fail(missing);
      const file = new File([bytes], args.file.name, { type: args.file.mime });
      code = args.file.kind === 'voice' ? 'Couldn’t prepare this recording' : 'Couldn’t prepare this file';
      const Prep = mod('WAWebPrepRawMedia'), Opaque = mod('WAWebMediaOpaqueData');
      if (typeof Prep?.prepRawMedia !== 'function' || typeof Opaque?.createFromData !== 'function') fail('whatsapp-changed');
      // Use WhatsApp's own prep/send pipeline, including document metadata,
      // thumbnails, encryption, upload and its message key construction.
      const opaque = await wait(Opaque.createFromData(file, file.type));
      const media: any = await wait(Prep.prepRawMedia(opaque, { asDocument: args.file.kind === 'document', isAudio: args.file.kind === 'audio', isPtt: args.file.kind === 'voice', filename: args.file.name, ...(args.file.kind === 'voice' ? { precomputedFields: { duration: Math.ceil(args.file.duration!), waveform: new Uint8Array(args.file.waveform!) } } : {}) }));
      if (typeof media?.waitForPrep !== 'function' || typeof media?.sendToChat !== 'function') fail('whatsapp-changed');
      const prepared: any = await wait(media.waitForPrep());
      if (args.file.kind === 'voice' && (prepared?.type !== 'ptt' || !prepared?.mimetype?.startsWith('audio/ogg'))) fail('whatsapp-changed');
      if (args.file.kind === 'audio' && prepared?.type !== 'audio') fail('whatsapp-changed');
      assert(); draft(); code = 'send-error'; invoked = true;
      pending = media.sendToChat({ chat: target, options: { caption: args.text, onMsgKeyCreated } });
    }
    const observeTuple = (value: any) => { if (Array.isArray(value)) value.forEach(p => { if (typeof p?.then === 'function') void Promise.resolve(p).catch(() => {}); }); return value; };
    // Keep exclusivity past our deadline until the actual sender and every
    // returned operation settle. A deadline cannot cancel WhatsApp's send.
    outstanding = Promise.resolve(pending).then(value => { observeTuple(value); return Array.isArray(value) ? Promise.allSettled(value) : undefined; }, () => undefined);
    void outstanding.then(() => { settled = true; });
    const value: any = await wait(Promise.resolve(pending).then(observeTuple));
    const returned: any = Array.isArray(value) ? await wait(value[0]) : value?.message ?? value?.msg ?? value;
    const model = createdKey ? Collections.Msg?.get(createdKey) ?? target.msgs?.get(createdKey) ?? returned : returned;
    if (Array.isArray(value) && value[1]) await wait(value[1]);
    const key = createdKey?.toString?.() ?? model?.id?.toString?.();
    if (!key || model?.id?.toString?.() !== key || model?.id?.fromMe !== true || !model?.id?.remote?.equals(target.id) || !model?.to?.equals(target.id)) fail('whatsapp-changed');
    const confirmUntil = Math.min(deadline, Date.now() + 4000);
    do {
      check(); const current = Collections.Msg?.get(model.id) ?? model;
      if (current.id?.toString?.() === key && current.id?.fromMe === true && current.id.remote?.equals(target.id) && current.to?.equals(target.id) && current.ack >= 1) return { outcome: 'confirmed', code: 'Sent' };
      await wait(pause(100));
    } while (Date.now() < confirmUntil);
    return { outcome: 'unknown', code: 'Not confirmed · check the chat first' };
  } catch {
    return { outcome: invoked ? 'unknown' : 'not-sent', code: invoked && code !== 'whatsapp-changed' ? 'Not confirmed · check the chat first' : code, fatal: ['whatsapp-changed','send-error','account-warning','logged-out'].includes(code) };
  } finally {
    clearTimeout(timer);
    // Restore only the exact original model. This has its own short bound and
    // cannot resume a timed-out send continuation.
    if (original && target && original !== target && typeof Cmd?.openChatBottom === 'function') {
      try { if (chats.get(original.id) === original) { let restoreTimer: ReturnType<typeof setTimeout> | undefined; try { await Promise.race([Promise.resolve(Cmd.openChatBottom({ chat: original, chatEntryPoint: 'web' })), new Promise(r => { restoreTimer = setTimeout(r,1000); })]); } finally { clearTimeout(restoreTimer); } } } catch { /* Sending outcome stays authoritative. */ }
    }
    const release = () => { if (ownToken && page.__whatsappCompanionScheduledInFlight === args.nonce) delete page.__whatsappCompanionScheduledInFlight; };
    if (outstanding && !settled) void outstanding.then(release); else release();
  }
}
export function scheduledScript(raw: ScheduleArguments) {
  const args = scheduleArgumentsSchema.parse(raw);
  // Empty-composer helper is self-contained, including its nested predicates.
  const emptySource = `function(editor,composing){ if(!editor?.isConnected||composing||editor.getAttribute('contenteditable')!=='true')return false; if(editor.querySelector('img,svg,canvas,video,audio,iframe,object,embed,[data-mention],[data-plain-text],.mention,[data-testid*=mention]'))return false; const nodes=[...editor.querySelectorAll('*')]; return !editor.textContent.replace(/[\\u200b\\ufeff]/g,'') && nodes.every(n=>['P','DIV','SPAN','BR'].includes(n.tagName)) && nodes.filter(n=>n.tagName==='BR').length<=1 && nodes.filter(n=>['P','DIV'].includes(n.tagName)).every(n=>nodes.filter(m=>['P','DIV'].includes(m.tagName)).every(m=>n.contains(m)||m.contains(n))); }`;
  return `(function(){const composerProvablyEmpty=${emptySource};return (${scheduledMain.toString()})(${readChatTitle.toString()},composerProvablyEmpty,${readDraft.toString()},${JSON.stringify(args)});})()`;
}
