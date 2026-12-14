import { z } from 'zod';
export const SCHEDULE_MIN = 60_000;
export const SCHEDULE_MAX = 14 * 86400_000;
export const SCHEDULE_GRACE = 10 * 60_000;
export const SCHEDULE_FILE_MAX = 100 * 1024 * 1024;
export const scheduleDestinationSchema = z.object({
  wid: z.string().max(100).regex(/^\d+(?:-\d+)?@(c\.us|s\.whatsapp\.net|g\.us|lid)$/),
  title: z.string().min(1).max(1024), kind: z.enum(['direct', 'group'])
}).strict();
export const scheduledFileSchema = z.object({
  id: z.string().uuid(), hash: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().min(1).max(255),
  mime: z.string().min(1).max(150), size: z.number().int().min(1).max(SCHEDULE_FILE_MAX), kind: z.enum(['image', 'video', 'audio', 'voice', 'document']),
  duration: z.number().min(1).max(900).optional(), waveform: z.array(z.number().int().min(0).max(100)).length(64).optional()
}).strict().refine(f => f.kind !== 'voice' || f.mime === 'audio/ogg; codecs=opus' && f.duration !== undefined && f.waveform !== undefined, 'Invalid voice recording');
export const scheduledJobSchema = z.object({
  id: z.string().uuid(), route: z.enum(['local','native']), destination: scheduleDestinationSchema,
  text: z.string().max(8000), file: scheduledFileSchema.optional(), due: z.number().int().nonnegative().safe(),
  createdAt: z.number().int().nonnegative().safe(), state: z.enum(['pending', 'waiting-whatsapp', 'waiting-draft', 'attempting', 'sent', 'missed', 'failed', 'unknown']),
  native: z.object({ nonce:z.string().uuid(), baseline:z.array(z.string().max(300)).max(1000), msgId:z.string().max(300).optional(), settled:z.boolean().optional(), neverInvoked:z.boolean().optional(), cancelling:z.literal(true).optional() }).strict().optional(),
  attemptedAt: z.number().int().nonnegative().safe().optional(), attemptId: z.string().uuid().optional(),
  sentAt: z.number().int().nonnegative().safe().optional(), reason: z.string().max(200).optional(),
  fingerprint: z.string().min(1).max(200), waitUntil: z.number().int().nonnegative().safe().optional()
}).strict().refine(j => j.route==='local'?!j.native:Boolean(j.native)&&['waiting-whatsapp','failed'].includes(j.state), 'Invalid native intent.').refine(j => Boolean(j.text.trim() || j.file), 'A message or file is required.').refine(j => j.file?.kind !== 'voice' || !j.text.trim(), 'Voice messages have no caption.').refine(j => j.state !== 'attempting' || Boolean(j.attemptId && j.attemptedAt !== undefined), 'An attempt must have a durable identity.');
export type ScheduledJob = z.infer<typeof scheduledJobSchema>;
export type ScheduledFile = z.infer<typeof scheduledFileSchema>;
export type ScheduleDestination = z.infer<typeof scheduleDestinationSchema>;
export const scheduleResultSchema = z.object({ outcome: z.enum(['confirmed', 'not-sent', 'unknown']), code: z.string().max(200), fatal: z.boolean().optional() }).strict();
export type ScheduleResult = z.infer<typeof scheduleResultSchema>;
export type ScheduleEditor = { nonce: string; destination: ScheduleDestination; fingerprint: string; text: string; file?: ScheduledFile; due?: number; jobId?: string; native?: boolean; nativeIntentId?: string; nativeError?: 'routeChanged' | 'refusedReason'; nativeRetry?: boolean; nativeRefused?: boolean; busy?: boolean; deliveredAt?: number; originalSent?: boolean; voice?: { id: string; recording: boolean; duration: number; waveform: number[]; revision: number } };
export type ScheduleRuntime = { chatWid?: string; connected?: boolean; loggedOut?: boolean; nativeAvailability?: import('./native-scheduled').NativeAvailability; nativeJobs?: import('./native-scheduled').NativeListJob[]; startAtLogin?: boolean; editor?: ScheduleEditor; countdown?: { id: string; title: string; until: number }; sending?: { title: string; image?: string }; notice?: { id: string; text: string; until: number }; disabledReason?: string; voiceInput?: string; voiceDrafts?: { wid: string; title: string; duration: number }[] };
export function scheduleTimeError(due: number, now = Date.now()) {
  return !Number.isFinite(due) || due < now + SCHEDULE_MIN || due > now + SCHEDULE_MAX ? 'Pick a time between 1 minute and 14 days from now.' : '';
}
export const scheduleArgumentsSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('resolve'), nonce: z.string().uuid(), deadline: z.number() }).strict(),
  z.object({ phase: z.literal('probe'), nonce: z.string().uuid(), deadline: z.number() }).strict(),
  z.object({ phase: z.enum(['send', 'open', 'draft']), nonce: z.string().uuid(), deadline: z.number(), destination: scheduleDestinationSchema, fingerprint: z.string().max(200), text: z.string().max(8000), file: scheduledFileSchema.optional(), url: z.string().max(300).optional(), expected: z.string().max(8000).optional() }).strict()
]);
export type ScheduleArguments = z.infer<typeof scheduleArgumentsSchema>;
