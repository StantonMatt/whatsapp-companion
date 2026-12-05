// Chromium records Opus in WebM. Keep the encoded packets; only change the
// container to WhatsApp's Ogg/Opus format. No decoder, native binary or network.
export const VOICE_MAX_SECONDS = 15 * 60;
export function voiceWaveform(peaks: number[], bins = 64): number[] {
  if (!peaks.length) return Array(bins).fill(0);
  const values = Array.from({ length: bins }, (_, i) => {
    const start = Math.floor(i * peaks.length / bins), end = Math.max(start + 1, Math.floor((i + 1) * peaks.length / bins));
    let peak = 0; for (let j = start; j < end; j++) peak = Math.max(peak, Number.isFinite(peaks[j]) ? Math.abs(peaks[j]) : 0);
    return peak;
  });
  const max = Math.max(...values, 0.01);
  return values.map(p => Math.round(Math.min(100, p / max * 100)));
}
export function opusSamples(packet: Uint8Array): number {
  if (!packet.length) throw new Error('Empty Opus packet');
  const toc = packet[0], config = toc >> 3;
  const frame = config >= 16 ? 120 << (config & 3) : config >= 12 ? 480 << (config & 1) : (config & 3) === 3 ? 2880 : 480 << (config & 3);
  const count = (toc & 3) === 0 ? 1 : (toc & 3) === 3 ? (packet[1] ?? 0) & 63 : 2;
  if (!count || frame * count > 5760) throw new Error('Invalid Opus duration');
  return frame * count;
}
function vint(b: Uint8Array, at: number, id = false): { value: number; length: number; unknown: boolean } | undefined {
  const first = b[at]; if (!first) return;
  let length = 1, mask = 128; while (!(first & mask) && length < 8) { length++; mask >>= 1; }
  if (at + length > b.length || id && length > 4) return;
  let value = id ? first : first & (mask - 1), unknown = !id && value === mask - 1;
  for (let i = 1; i < length; i++) { value = value * 256 + b[at + i]; unknown = unknown && b[at + i] === 255; }
  return { value, length, unknown };
}
export function webmOpus(bytes: Uint8Array) {
  let head: Uint8Array | undefined; const packets: Uint8Array[] = [];
  const containers = new Set([0x18538067, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0]);
  if (bytes.length < 4 || bytes[0] !== 0x1a || bytes[1] !== 0x45) throw new Error('Invalid WebM recording');
  const ends: number[] = [];
  for (let at = 0; at < bytes.length;) {
    while (ends.length && at >= ends.at(-1)!) ends.pop();
    const end = Math.min(bytes.length, ends.at(-1) ?? bytes.length);
    const id = vint(bytes, at, true); if (!id) break;
    const size = vint(bytes, at + id.length); if (!size) break;
    const from = at + id.length + size.length, to = size.unknown ? end : from + size.value;
    if (containers.has(id.value)) {
      if (!size.unknown) ends.push(to);
      if (ends.length > 8) throw new Error('Invalid WebM nesting');
      at = from; continue;
    }
    if (to > end || size.unknown) break;
    if (id.value === 0x63a2 && new TextDecoder().decode(bytes.subarray(from, from + 8)) === 'OpusHead') head = bytes.slice(from, to);
    if (id.value === 0xa3 || id.value === 0xa1) {
      const track = vint(bytes, from);
      if (!track || track.value !== 1 || (bytes[from + track.length + 2] & 6)) throw new Error('Unsupported WebM audio block');
      const packet = bytes.slice(from + track.length + 3, to); opusSamples(packet); packets.push(packet);
    }
    at = to;
  }
  if (!head || head.length < 19 || head[8] !== 1 || head[9] !== 1 || head[18] !== 0) throw new Error('A mono Opus recording is required');
  return { head, packets };
}
// Read the complete, single-packet pages produced by our own muxer. Restored
// recordings keep this encoded prefix while new microphone takes stay WebM.
export function recordedOggOpus(bytes: Uint8Array) {
  const packets: Uint8Array[] = [];
  for (let at = 0; at < bytes.length;) {
    if (at + 27 > bytes.length || new TextDecoder().decode(bytes.subarray(at, at + 4)) !== 'OggS' || bytes[at + 4] !== 0 || bytes[at + 5] & 1) throw new Error('Invalid saved recording');
    const count = bytes[at + 26], from = at + 27 + count;
    if (!count || from > bytes.length || bytes[from - 1] === 255) throw new Error('Invalid saved recording');
    let size = 0;
    for (let i = at + 27; i < from; i++) { if (i < from - 1 && bytes[i] !== 255) throw new Error('Invalid saved recording'); size += bytes[i]; }
    const end = from + size;
    if (end > bytes.length) throw new Error('Invalid saved recording');
    packets.push(bytes.slice(from, end)); at = end;
  }
  const [head, tags, ...audio] = packets;
  if (!head || head.length < 19 || new TextDecoder().decode(head.subarray(0, 8)) !== 'OpusHead' || head[8] !== 1 || head[9] !== 1 || head[18] !== 0 || !tags || new TextDecoder().decode(tags.subarray(0, 8)) !== 'OpusTags') throw new Error('Invalid saved recording');
  audio.forEach(opusSamples);
  return { head, packets: audio };
}
export function oggOpus(segments: Uint8Array[], original?: Uint8Array) {
  const parsed = [...(original ? [recordedOggOpus(original)] : []), ...segments.map(webmOpus)], packets = parsed.flatMap(p => p.packets);
  if (!packets.length) throw new Error('Record at least one second.');
  const head = parsed[0].head, preSkip = head[10] | head[11] << 8;
  const pages: Uint8Array[] = []; let sequence = 0, samples = 0;
  const page = (data: Uint8Array[], granule: number, flags: number) => {
    const laces = data.flatMap(p => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255]);
    if (laces.length > 255) throw new Error('Opus page too large');
    const out = new Uint8Array(27 + laces.length + data.reduce((n, p) => n + p.length, 0)), view = new DataView(out.buffer);
    out.set(new TextEncoder().encode('OggS')); out[5] = flags; view.setBigUint64(6, BigInt(granule), true); view.setUint32(14, 1, true); view.setUint32(18, sequence++, true); out[26] = laces.length; out.set(laces, 27);
    let at = 27 + laces.length; for (const p of data) { out.set(p, at); at += p.length; }
    let crc = 0; for (const byte of out) { crc ^= byte << 24; for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1; }
    view.setUint32(22, crc >>> 0, true); pages.push(out);
  };
  page([head], 0, 2);
  const tags = new Uint8Array(16); tags.set(new TextEncoder().encode('OpusTags')); page([tags], 0, 0);
  let used = 0;
  for (const packet of packets) {
    samples += opusSamples(packet); used++;
    const last = used === packets.length || samples >= VOICE_MAX_SECONDS * 48000 + preSkip;
    page([packet], last ? Math.min(samples, VOICE_MAX_SECONDS * 48000 + preSkip) : samples, last ? 4 : 0);
    if (last) break;
  }
  const result = new Uint8Array(pages.reduce((n, p) => n + p.length, 0)); let at = 0;
  for (const p of pages) { result.set(p, at); at += p.length; }
  return { bytes: result, duration: Math.min(VOICE_MAX_SECONDS, Math.max(0, samples - preSkip) / 48000) };
}
