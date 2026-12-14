import type { NativeRouteReason } from './native-scheduled';
// The existing UI uses English literals; dates follow the system locale.
// Spanish copy is available for the same labels without changing that contract.
// Native-route copy, aligned with the approved English/Spanish label table.
export const nativeLabels = {
  whatsapp:['Sent by WhatsApp · your computer can be off','Lo envía WhatsApp · el computador puede estar apagado'],
  companion:['Sent by Companion · keep it running','Lo envía Companion · mantenlo abierto'],
  voice:['WhatsApp doesn’t schedule voice messages.','WhatsApp no programa mensajes de voz.'],
  document:['WhatsApp doesn’t schedule documents.','WhatsApp no programa documentos.'],
  audio:['WhatsApp doesn’t schedule audio files.','WhatsApp no programa archivos de audio.'],
  minimum:['WhatsApp needs at least 10 minutes.','WhatsApp necesita al menos 10 minutos.'],
  chat:['WhatsApp can’t schedule in this chat.','WhatsApp no puede programar en este chat.'],
  limit:['This chat has 30 messages scheduled in WhatsApp.','Este chat tiene 30 mensajes programados en WhatsApp.'],
  offline:['WhatsApp isn’t connected.','WhatsApp no está conectado.'],
  unavailable:['WhatsApp scheduling isn’t available right now.','La programación de WhatsApp no está disponible ahora.'],
  scheduling:['Scheduling…','Programando…'],saving:['Saving…','Guardando…'],
  refused:['WhatsApp couldn’t schedule it','WhatsApp no pudo programarlo'],
  refusedLimit:['This chat already has 30 messages scheduled in WhatsApp.','Este chat ya tiene 30 mensajes programados en WhatsApp.'],
  routeChanged:['Nothing was saved. Companion needs this computer to stay on.','No se guardaron los cambios. Companion necesita que este computador siga encendido.'],
  refusedReason:['WhatsApp didn’t accept it.','WhatsApp no lo aceptó.'],
  withCompanion:['Schedule with Companion','Programar con Companion'],
  retry:['Try again','Reintentar'],
  scheduled:['Scheduled in WhatsApp for','Programado en WhatsApp para'],
  undoFailed:['Couldn’t undo. It’s still scheduled in WhatsApp.','No se pudo deshacer. Sigue programado en WhatsApp.'],
  notScheduled:['Not scheduled · WhatsApp didn’t accept the change','Sin programar · WhatsApp no aceptó el cambio'],
  companionTooltip:['Sent by Companion from this computer','Lo envía Companion desde este computador'],
  whatsappTooltip:['Sent by WhatsApp','Lo envía WhatsApp'],
  delete:['Delete this scheduled message? It’s removed from WhatsApp too.','¿Eliminar este mensaje programado? También se quita de WhatsApp.'],
  originalSent:['WhatsApp already sent the original message. Your changes weren’t saved.','WhatsApp ya envió el mensaje original. No se guardaron tus cambios.'],
  delivered:['WhatsApp already sent this at {time}. Your changes weren’t saved.','WhatsApp ya lo envió a las {time}. Tus cambios no se guardaron.'],
  phone:['Edit it on your phone','Edítalo en tu teléfono'],
  needsConnection:['Needs WhatsApp connected','Requiere WhatsApp conectado'],
  disconnected:['WhatsApp isn’t connected. Messages sent by Companion wait up to 10 minutes, then show as not sent. Messages scheduled in WhatsApp aren’t affected.','WhatsApp no está conectado. Los mensajes que envía Companion esperan hasta 10 minutos y luego aparecen como no enviados. Los programados en WhatsApp no se ven afectados.'],
  loggedOut:['WhatsApp is logged out. Messages sent by Companion are paused until you link your phone again. Those sent by WhatsApp are listed on your phone.','WhatsApp cerró la sesión. Los mensajes que envía Companion están en pausa hasta que vuelvas a vincular tu teléfono. Los que envía WhatsApp aparecen en tu teléfono.'],
  notice:['WhatsApp sends text, photos and videos itself, even with this computer off. Documents, audio and voice messages are sent by Companion, so this computer must be on with Companion running (it can stay in the tray).','WhatsApp envía por sí mismo textos, fotos y videos, aunque este computador esté apagado. Los documentos, audios y mensajes de voz los envía Companion, así que este computador debe estar encendido y con Companion abierto (puede quedar en la bandeja).'],
  turnOff:['Turn off? {local} messages sent by Companion won’t be sent until you turn it back on. {native} scheduled in WhatsApp will still be sent; manage them on your phone.','¿Desactivar? {local} mensajes que envía Companion no se enviarán hasta que lo vuelvas a activar. {native} programados en WhatsApp se enviarán igual; adminístralos en tu teléfono.']
} as const;
export function nativeLabel(key:keyof typeof nativeLabels|NativeRouteReason,locale='en'){return nativeLabels[key][locale.startsWith('es')?1:0];}
