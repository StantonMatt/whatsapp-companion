import { z } from 'zod';
import { scheduledJobSchema, type ScheduleRuntime } from './scheduled-message';
import { MAX_STICKER_DATA_URL_LENGTH, MAX_STICKER_BYTES, MAX_LIBRARY_BYTES, MAX_LIBRARY_STICKERS } from './sticker-limits';
import type { StickerSend, StickerSendBlockedReason } from './sticker-transfer';

export const providerSchema = z.enum(['openai', 'anthropic']);
export type Provider = z.infer<typeof providerSchema>;
export const modelIdSchema = z.string().min(1).max(250).regex(/^[a-zA-Z0-9._:-]+$/);
export type ModelOption = { id: string; name: string };
export type ModelsResult = { models: ModelOption[]; error?: string; cancelled?: boolean };
export const reasoningEffortSchema = z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export const preferencesSchema = z.object({
  aiFeatures: z.boolean().default(false),
  directStickerSend: z.boolean().default(false),
  scheduledSend: z.boolean().default(false),
  automaticStickerTags: z.boolean().default(false),
  suggestions: z.boolean(),
  tone: z.enum(['natural', 'friendly', 'professional', 'direct']),
  length: z.enum(['brief', 'balanced', 'detailed']),
  language: z.string().max(80),
  emoji: z.enum(['match', 'none', 'light']),
  instructions: z.string().max(4000),
  style: z.enum(['off', 'general', 'conversation']),
  learnFromSent: z.boolean(),
  shareContext: z.boolean()
}).strict();
export type Preferences = z.infer<typeof preferencesSchema>;
export const directStickerDisabledReasonSchema = z.enum(['logged-out', 'account-warning', 'send-error', 'whatsapp-changed']);
export type DirectStickerDisabledReason = z.infer<typeof directStickerDisabledReasonSchema>;
// Safety metadata is main-owned and global only, never a preference patch.
const globalPreferencesSchema = preferencesSchema.extend({
  scheduledNoticeSeen: z.boolean().optional(),
  scheduledDisabledReason: z.string().max(200).optional(),
  directStickerDisabledReason: directStickerDisabledReasonSchema.optional(),
  directStickerDisabledAt: z.number().int().nonnegative().safe().optional()
});
// Defaults migrate complete global preferences; sparse patches/overrides must
// leave omitted fields alone (Zod's partial() preserves field defaults).
const preferencesPatchSchema = preferencesSchema.extend({ scheduledSend: z.boolean(), aiFeatures: z.boolean(), directStickerSend: z.boolean(), automaticStickerTags: z.boolean() }).partial();
export type ChatKind = 'direct' | 'group' | 'unknown';
export const chatIdSchema = z.string().regex(/^[\d-]+@(c\.us|s\.whatsapp\.net|g\.us|lid)$/);
export const settingsIdSchema = z.union([chatIdSchema, z.string().regex(/^local:[0-9a-f-]{36}$/)]);
export const scopeSchema = z.union([z.literal('global'), settingsIdSchema]);
export const panelSchema = z.enum(['settings', 'stickers', 'chat', 'scheduled', 'scheduled-chat', 'schedule-compose']).nullable();
export type Panel = z.infer<typeof panelSchema>;
export type Scope = z.infer<typeof scopeSchema>;
export const autoSchema = z.object({
  enabled: z.boolean(), startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(0).max(23),
  dailyLimit: z.number().int().min(1).max(20),
  cooldownMinutes: z.number().int().min(1).max(1440),
  delaySeconds: z.number().int().min(15).max(120),
  paused: z.boolean()
}).strict();
export type AutoRules = z.infer<typeof autoSchema>;
export const autoPatchSchema = autoSchema.omit({ enabled: true, paused: true }).partial();
export type AutoPatch = z.infer<typeof autoPatchSchema>;
export const autoPermissionSchema = z.enum(['enable', 'disable', 'pause', 'resume']);
export type AutoPermission = z.infer<typeof autoPermissionSchema>;
export const defaultAuto: AutoRules = { enabled: false, startHour: 9, endHour: 18, dailyLimit: 5, cooldownMinutes: 10, delaySeconds: 30, paused: false };
export const defaults: Preferences = {
  aiFeatures: false, directStickerSend: false, scheduledSend: false, automaticStickerTags: false, suggestions: false, tone: 'natural', length: 'brief', language: 'Match the conversation',
  emoji: 'match', instructions: '', style: 'off', learnFromSent: false, shareContext: false
};
const attachmentSchema = z.enum(['image', 'sticker', 'audio', 'video', 'document']);
const attachmentNameSchema = z.string().min(1).max(255);
export const messageSchema = z.object({
  id: z.string().max(250), text: z.string().max(4000), outgoing: z.boolean().nullable(),
  directionFallback: z.literal(true).optional(),
  sender: z.string().min(1).max(150).optional(), attachment: attachmentSchema.optional(), attachmentName: attachmentNameSchema.optional(),
  quoted: z.object({ sender: z.string().min(1).max(150).optional(), text: z.string().max(4000), attachment: attachmentSchema.optional(), attachmentName: attachmentNameSchema.optional() }).strict().optional()
}).strict();
export type Message = z.infer<typeof messageSchema>;
export const snapshotSchema = z.object({
  chatId: chatIdSchema.nullable(), name: z.string().max(1024), kind: z.enum(['direct', 'group', 'unknown']),
  messages: z.array(messageSchema).max(30), draft: z.string().max(8000),
  // A visible, stable conversation can be open even when its composer is missing.
  conversationOpen: z.boolean(),
  composing: z.boolean(), focused: z.boolean(), caretAtEnd: z.boolean(), ready: z.boolean(), atBottom: z.boolean(),
  revision: z.string().max(100),
  stickerPreparation: z.string().max(100).optional(),
  activity: z.number().int().nonnegative(),
  editRevision: z.number().int().nonnegative(),
  recorderActive: z.boolean().optional(),
  draftIssue: z.enum(['too-long', 'unsupported']).nullable(),
}).strict();
// settingsId is assigned only in the main process; the remote schema rejects it.
export type Snapshot = z.infer<typeof snapshotSchema> & { settingsId?: string | null };
export const emptySnapshot: Snapshot = { chatId: null, name: '', kind: 'direct', messages: [], draft: '', conversationOpen: false, composing: false, focused: false, caretAtEnd: false, ready: false, atBottom: false, revision: '', activity: 0, editRevision: 0, draftIssue: null };
export const profileSchema = z.object({
  description: z.string().max(2000), samples: z.number().int().min(0), updatedAt: z.number(),
  source: z.enum(['observed', 'selected', 'edited'])
}).strict();
export type StyleProfile = z.infer<typeof profileSchema>;
export const stickerImageSchema = z.string().max(MAX_STICKER_DATA_URL_LENGTH).regex(/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/);
const stickerBaseSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  firstSeen: z.number(), lastSeen: z.number(),
  fingerprint: z.object({
    version: z.literal(1), animated: z.boolean(), hash: z.string().regex(/^[a-f0-9]{16}$/),
    // 9 × 8 RGB pixels, composited over white, encoded as exactly 216 bytes.
    pixels: z.string().length(288).regex(/^[A-Za-z0-9+/]+$/)
  }).strict().optional()
}).strict();
const searchTermsSchema = z.string().max(4000);
// Read existing collections without dropping any labels, synonyms or captions.
// Subsequent saves use the single searchTerms field.
export const legacyStickerSchema = z.union([
  stickerBaseSchema.extend({ image: stickerImageSchema }).extend({ searchTerms: searchTermsSchema }).strict(),
  stickerBaseSchema.extend({ image: stickerImageSchema }).extend({ tags: z.array(z.string().max(60)).max(30), keywords: z.string().max(1000) }).strict()
    .transform(({ tags, keywords, ...sticker }) => ({ ...sticker, searchTerms: [...tags, keywords].filter(Boolean).join(', ') }))
]);
export const stickerGroupIdSchema = z.string().uuid();
export const stickerGroupNameSchema = z.string().trim().min(1).max(40);
export const stickerGroupSchema = z.object({ id: stickerGroupIdSchema, name: stickerGroupNameSchema }).strict();
export type StickerGroup = z.infer<typeof stickerGroupSchema>;
// Optional local lookup hint for a received sound sticker. Never a send destination.
export const soundSourceSchema = z.string().max(256).regex(/^(?:true|false)_\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|g\.us|lid)_[a-zA-Z0-9-]+(?:_\d+@(?:c\.us|s\.whatsapp\.net|lid))?$/);
export const stickerSchema = stickerBaseSchema.extend({
  soundSource: soundSourceSchema.optional(),
  groups: z.array(stickerGroupIdSchema).max(50).default([]),
  searchTerms: searchTermsSchema, kind: z.enum(['static', 'animated']), size: z.number().int().min(12).max(MAX_STICKER_BYTES)
}).strict();
export const discoveredStickerSchema = stickerBaseSchema.extend({ searchTerms: searchTermsSchema, image: stickerImageSchema, soundSource: soundSourceSchema.optional() }).strict();
export type DiscoveredSticker = z.infer<typeof discoveredStickerSchema>;
export type Sticker = z.infer<typeof stickerSchema>;
const stateBaseSchema = z.object({
  desktop: z.object({ notifications: z.enum(['allowed', 'denied']).optional(), startAtLogin: z.boolean().optional(), voiceInput: z.string().max(500).optional() }).strict().default({}),
  scheduled: z.array(scheduledJobSchema).max(200).default([]),
  scheduledAttempts: z.array(z.number().int().nonnegative().safe()).max(100).default([]),
  version: z.literal(1), global: globalPreferencesSchema,
  direct: preferencesPatchSchema, group: preferencesPatchSchema,
  chats: z.record(z.string(), preferencesPatchSchema),
  provider: providerSchema, models: z.object({ openai: modelIdSchema, anthropic: modelIdSchema }),
  reasoning: z.object({ openai: z.record(modelIdSchema, reasoningEffortSchema), anthropic: z.record(modelIdSchema, reasoningEffortSchema) }).strict().default(() => ({ openai: {}, anthropic: {} })),
  conversations: z.record(z.string(), z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(200)).default({}),
  profiles: z.record(z.string(), profileSchema),
  auto: z.record(z.string(), autoSchema),
  ledger: z.record(z.string(), z.array(z.object({ at: z.number(), messageId: z.string().max(250) })).max(100)),
  stickers: z.array(legacyStickerSchema).max(MAX_LIBRARY_STICKERS),
  forgottenStickers: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(5000).default([]),
  // Links clicked in WhatsApp open in the browser; skipped chats open without asking.
  links: z.object({ confirm: z.boolean(), skipChats: z.array(settingsIdSchema).max(5000) }).strict().default(() => ({ confirm: true, skipChats: [] }))
}).strict();
export const legacyStateSchema = stateBaseSchema;
export const stateSchema = stateBaseSchema.extend({ version: z.literal(2), stickers: z.array(stickerSchema).max(MAX_LIBRARY_STICKERS), stickerGroups: z.array(stickerGroupSchema).max(50).default([]) }).strict()
  .superRefine((state, context) => {
    if (new Set(state.scheduled.map(j => j.id)).size !== state.scheduled.length) context.addIssue({ code: 'custom', message: 'Duplicate scheduled messages.' });
    const groupIds = new Set(state.stickerGroups.map(g => g.id));
    const names = new Set(state.stickerGroups.map(g => g.name.toLowerCase()));
    if (groupIds.size !== state.stickerGroups.length || names.size !== state.stickerGroups.length) context.addIssue({ code: 'custom', message: 'Duplicate sticker groups.' });
    if (state.stickers.some(s => new Set(s.groups).size !== s.groups.length || s.groups.some(id => !groupIds.has(id)))) context.addIssue({ code: 'custom', message: 'Invalid sticker group references.' });
    const ids = new Set(state.stickers.map(s => s.id));
    if (ids.size !== state.stickers.length || state.stickers.some(s => state.forgottenStickers.includes(s.id))) context.addIssue({ code: 'custom', message: 'Invalid sticker references.' });
    if (state.stickers.reduce((total, s) => total + s.size, 0) > MAX_LIBRARY_BYTES) context.addIssue({ code: 'custom', message: 'Sticker library is full.' });
  });
export type State = z.infer<typeof stateSchema>;
export function initialState(): State {
  return { version: 2, desktop: {}, scheduled: [], scheduledAttempts: [], global: { ...defaults }, direct: {}, group: {}, chats: {},
    provider: 'openai', models: { openai: 'gpt-6-luna', anthropic: 'claude-sonnet-5-5' }, reasoning: { openai: {}, anthropic: {} },
    conversations: {}, profiles: {}, auto: {}, ledger: {}, stickers: [], stickerGroups: [], forgottenStickers: [], links: { confirm: true, skipChats: [] } };
}
export type ViewBounds = { x: number; y: number; width: number; height: number };
export type StickerShield = { nonce: string; image: string; bounds: ViewBounds; panel: ViewBounds };

export type StickerTagError = 'no-key' | 'auth' | 'quota' | 'offline' | 'no-vision' | 'rate-limit' | 'failed';
export type StickerTagSuggestion = { searchTerms: string; groups: string[] };
export type StickerTagItem = { state: 'queued' | 'working' | 'done' | 'failed' | 'suggested'; provider?: Provider; nonce?: string; suggestion?: StickerTagSuggestion; error?: StickerTagError };
export type StickerTagProgress = { state: 'running' | 'done' | 'partial' | 'stopped' | 'blocked'; total: number; completed: number; tagged: number; failed: number; error?: StickerTagError; provider: Provider };
export type Status = {
  sequence: number;
  runtimePaused: boolean;
  schedule?: ScheduleRuntime;
  // The controls projection supplies deletion history without its main-only ids.
  state: State & { hasForgotten?: boolean }; chat: Pick<Snapshot, 'chatId' | 'settingsId' | 'name' | 'kind' | 'ready'> & { canSendSticker: boolean; stickerSendBlockedReason?: StickerSendBlockedReason; loadedSentSamples?: number; destinationToken?: string };
  panel?: Panel; theme?: 'dark' | 'light';
  stickerLibraryError?: string;
  soundStickerIds?: string[];
  stickerTagging?: StickerTagProgress | null;
  stickerTags?: Record<string, StickerTagItem>;
  stickerTagPause?: StickerTagError | null;
  stickerLocation?: { id: string; state: 'looking' | 'found' | 'missing' | 'unavailable' } | null;
  stickerSend?: StickerSend | null;
  stickerShield?: StickerShield | null;
  keys: Record<Provider, boolean>; secureStorage: boolean; fixture: boolean;
  message: string; pending: { text: string; due: number } | null;
};
// Controls receive only changed UI fields; main-only durable records never cross IPC.
export type ControlsState = Omit<State, 'scheduledAttempts' | 'conversations' | 'ledger' | 'forgottenStickers' | 'stickers' | 'desktop'> & { stickers: Omit<Sticker, 'fingerprint' | 'soundSource'>[]; hasForgotten: boolean };
export type StatusUpdate = Partial<Omit<Status, 'state' | 'sequence' | 'stickerShield'>> & { sequence: number; state?: Partial<ControlsState>; stickerShield?: Omit<StickerShield, 'image'> & { image?: string } | null; stickerTagChanges?: { upsert: Record<string, StickerTagItem>; removed: string[] }; stickerChanges?: { upsert: Omit<Sticker, 'fingerprint' | 'soundSource'>[]; removed: string[] } };
export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('scheduleComposition'), composing: z.boolean() }).strict(),
  z.object({ type: z.literal('scheduleUpdate'), nonce: z.string().uuid(), text: z.string().max(8000), due: z.number().finite().optional() }).strict(),
  z.object({ type: z.literal('scheduleLogin'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('scheduleEnable'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('scheduleVoiceInput'), device: z.string().max(500) }).strict(),
  z.object({ type: z.literal('scheduleVoice'), operation: z.enum(['start','pause','delete']) }).strict(),
  z.object({ type: z.literal('scheduleOpen'), voice: z.boolean().optional(), id: z.string().uuid().optional() }).strict(),
  z.object({ type: z.literal('scheduleSave'), requireNative:z.boolean().optional(), sendNow: z.boolean().optional(), nonce: z.string().uuid(), text: z.string().max(8000), due: z.number().int().nonnegative().safe() }).strict(),
  z.object({ type: z.literal('scheduleClose'), text: z.string().max(8000).optional(), due: z.number().optional(), discard: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('scheduleFile'), remove: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('scheduleJob'), id: z.string().uuid(), operation: z.enum(['discard', 'send', 'open', 'text-only', 'undo', 'copy', 'save-recording', 'retry', 'companion']) }).strict(),
  z.object({ type: z.literal('scheduleNotNow') }).strict(),
  z.object({ type: z.literal('scheduleClear') }).strict(),
  z.object({ type: z.literal('preferences'), scope: scopeSchema, patch: preferencesPatchSchema }).strict()
    .refine(action => action.patch.scheduledSend === undefined && (action.scope === 'global' || (action.patch.aiFeatures === undefined && action.patch.directStickerSend === undefined && action.patch.automaticStickerTags === undefined && action.patch.scheduledSend === undefined))),
  z.object({ type: z.literal('resetPreferences'), scope: scopeSchema }).strict(),
  z.object({ type: z.literal('links'), confirm: z.boolean().optional(), resetChats: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('resetStylePreferences'), scope: settingsIdSchema }).strict(),
  z.object({ type: z.literal('provider'), provider: providerSchema, model: modelIdSchema }).strict(),
  z.object({ type: z.literal('reasoning'), provider: providerSchema, model: modelIdSchema, effort: reasoningEffortSchema }).strict(),
  z.object({ type: z.literal('key'), provider: providerSchema, key: z.string().min(1).max(503) }).strict(),
  z.object({ type: z.literal('deleteKey'), provider: providerSchema }).strict(),
  z.object({ type: z.literal('testProvider'), provider: providerSchema }).strict(),
  z.object({ type: z.literal('getKey'), provider: providerSchema }).strict(),
  z.object({ type: z.literal('checkSecureStorage') }).strict(),
  z.object({ type: z.literal('autoRules'), chatId: chatIdSchema, patch: autoPatchSchema }).strict(),
  z.object({ type: z.literal('autoPermission'), chatId: chatIdSchema, permission: autoPermissionSchema }).strict(),
  z.object({ type: z.literal('profile'), scope: z.union([z.literal('general'), settingsIdSchema]), description: z.string().max(2000) }).strict(),
  z.object({ type: z.literal('learn'), scope: z.union([z.literal('general'), settingsIdSchema]), examples: z.string().max(20000), sourceChatId: settingsIdSchema.optional() }).strict(),
  z.object({ type: z.literal('resetProfile'), scope: z.union([z.literal('general'), settingsIdSchema]) }).strict(),
  z.object({ type: z.literal('tagStickers'), ids: z.array(stickerBaseSchema.shape.id).min(1).max(MAX_LIBRARY_STICKERS) }).strict(),
  z.object({ type: z.literal('suggestStickerTags'), id: stickerBaseSchema.shape.id, nonce: z.string().uuid(), searchTerms: searchTermsSchema }).strict(),
  z.object({ type: z.literal('removeStickerTag'), id: stickerBaseSchema.shape.id }).strict(),
  z.object({ type: z.literal('stopStickerTags') }).strict(),
  z.object({ type: z.literal('retryStickerTags'), excludedIds: z.array(stickerBaseSchema.shape.id).max(MAX_LIBRARY_STICKERS) }).strict(),
  z.object({ type: z.literal('dismissStickerTags') }).strict(),
  z.object({ type: z.literal('sticker'), id: z.string().regex(/^[a-f0-9]{64}$/), searchTerms: searchTermsSchema, addGroups: z.array(stickerGroupIdSchema).max(3).optional() }).strict(),
  z.object({ type: z.literal('createStickerGroup'), name: stickerGroupNameSchema, stickerIds: z.array(stickerBaseSchema.shape.id).max(MAX_LIBRARY_STICKERS).optional() }).strict(),
  z.object({ type: z.literal('renameStickerGroup'), id: stickerGroupIdSchema, name: stickerGroupNameSchema }).strict(),
  z.object({ type: z.literal('deleteStickerGroup'), id: stickerGroupIdSchema }).strict(),
  z.object({ type: z.literal('stickerGroupMembership'), id: stickerBaseSchema.shape.id, groupId: stickerGroupIdSchema, member: z.boolean() }).strict(),
  z.object({ type: z.literal('bulkStickerGroupMembership'), stickerIds: z.array(stickerBaseSchema.shape.id).min(1).max(MAX_LIBRARY_STICKERS), groupId: stickerGroupIdSchema, member: z.boolean() }).strict(),
  z.object({ type: z.literal('forgetStickers'), ids: z.array(stickerBaseSchema.shape.id).min(1).max(MAX_LIBRARY_STICKERS).refine(ids => new Set(ids).size === ids.length, 'Duplicate sticker ids.') }).strict(),
  z.object({ type: z.literal('forgetSticker'), id: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ type: z.literal('locateSticker'), id: z.string().max(64), destinationToken: z.string().regex(/^[1-9][0-9]{0,15}$/) }).strict(),
  z.object({ type: z.literal('sendSticker'), id: z.string().regex(/^[a-f0-9]{64}$/), nonce: z.string().uuid(), destinationToken: z.string().regex(/^[1-9][0-9]{0,15}$/), still: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('cancelSticker') }).strict(),
  z.object({ type: z.literal('panel'), panel: panelSchema }).strict(),
  z.object({ type: z.literal('reload') }).strict(),
  z.object({ type: z.literal('cancelAuto') }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;
export type ActionResult = { ok: boolean; error?: string; message?: string };
export interface DesktopAPI { voiceRecording(request: { id: string; phase: 'segment' | 'finish' }): Promise<{ ok: boolean; segment?: string; error?: string }>; voiceChunk(request: { id: string; segment: string; bytes: Uint8Array; peaks: number[]; duration: number }): Promise<ActionResult>; scheduleFile(file: File, nonce: string): Promise<ActionResult>; subscribePanelNavigation(fn: (panel: Panel) => void): () => void; shieldReady(nonce: string, reducedMotion: boolean): Promise<void>; shieldFaded(nonce: string): Promise<void>; status(): Promise<Status>; models(provider: Provider, refresh?: boolean): Promise<ModelsResult>; action(action: Action): Promise<ActionResult>; subscribe(fn: (status: StatusUpdate) => void): () => void }

export function apiKeyError(provider: Provider, key: string): string | undefined {
  if (!/^sk-[A-Za-z0-9_-]{16,500}$/.test(key)) return 'This does not look like a valid API key.';
  if (provider === 'openai' && key.startsWith('sk-ant-')) return 'This looks like an Anthropic key.';
  if (provider === 'anthropic' && !key.startsWith('sk-ant-')) return 'This looks like an OpenAI key.';
}
