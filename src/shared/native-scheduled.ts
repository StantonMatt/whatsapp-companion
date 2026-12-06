import { z } from 'zod';
import { scheduleDestinationSchema, type ScheduledFile, type ScheduledJob } from './scheduled-message';
export const nativeAvailabilitySchema = z.object({
  account: z.boolean().nullable(), healthy: z.boolean(), chat: z.boolean(), media: z.boolean(), connected: z.boolean(),
  count: z.number().int().nonnegative(), min: z.number().positive(), max: z.number().positive()
}).strict();
export type NativeAvailability = z.infer<typeof nativeAvailabilitySchema>;
export const unavailableNative = (): NativeAvailability => ({account:null,healthy:false,chat:true,media:true,connected:true,count:0,min:600,max:1209600});
export type NativeRouteReason = 'voice'|'document'|'audio'|'minimum'|'chat'|'limit'|'offline'|'unavailable';
export function scheduledRoute(file: Pick<ScheduledFile,'kind'>|undefined, due: number|undefined, availability: NativeAvailability, now = Date.now()): {route:'local'|'native';reason?:NativeRouteReason} {
  if (availability.account === false) return {route:'local'};
  const reason: NativeRouteReason|undefined = file?.kind==='voice'?'voice':file?.kind==='document'?'document':file?.kind==='audio'?'audio':
    due!==undefined&&(Math.floor(due/1000)-Math.floor(now/60000)*60<availability.min||Math.floor(due/1000)-Math.floor(now/1000)>availability.max)?'minimum':
    !availability.chat||Boolean(file)&&!availability.media?'chat':availability.count>=30?'limit':!availability.connected?'offline':
    !availability.healthy||availability.account!==true?'unavailable':undefined;
  return reason?{route:'local',reason}:{route:'native'};
}
export const nativeItemSchema = z.object({
  msgId:z.string().min(1).max(300), destination:scheduleDestinationSchema, text:z.string().max(8000),
  due:z.number().int().nonnegative().safe(), kind:z.enum(['text','image','video']), failed:z.boolean(), oversized:z.boolean().optional()
}).strict();
export type NativeItem = z.infer<typeof nativeItemSchema>;
export const nativeSnapshotSchema = z.object({
  availability:nativeAvailabilitySchema, fingerprint:z.string().max(200), loggedOut:z.boolean(), items:z.array(nativeItemSchema).max(1000),
  delivered:z.array(z.string().max(300)).max(1000),
  presence:z.record(z.string().max(300),z.boolean()).default({}),
  receipts:z.record(z.string(),z.object({done:z.boolean(),accepted:z.boolean().optional(),msgId:z.string().max(300).optional(),invoked:z.boolean()}).strict())
}).strict();
export type NativeSnapshot = z.infer<typeof nativeSnapshotSchema>;
export type NativeListJob = ScheduledJob & { nativeKind?:'text'|'image'|'video'; editable?:boolean };
export const nativeResultSchema=z.object({outcome:z.enum(['confirmed','refused','waiting']),msgId:z.string().max(300).optional(),invoked:z.boolean(),fatal:z.boolean().optional()}).strict();
export type NativeResult=z.infer<typeof nativeResultSchema>;
