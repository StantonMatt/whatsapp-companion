import { constants, createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Transform, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SCHEDULE_FILE_MAX, scheduledFileSchema, type ScheduledFile } from '../shared/scheduled-message';
export const SCHEDULE_SCHEME = 'companion-scheduled';
// WhatsApp Web plays these inline; others (WAV, FLAC, AIFF, WebM) fail its media repair, so they go as documents.
const INLINE_AUDIO = new Set(['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/amr']);

export class ScheduledFiles {
  readonly directory: string;
  private cleanup: Promise<void> = Promise.resolve();
  private deletions = new Set<string>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private grants = new Map<string, { file: ScheduledFile; expires: number }>();
  constructor(directory: string) { this.directory = join(directory, 'scheduled'); }
  private path(file: ScheduledFile) { return join(this.directory, `${scheduledFileSchema.parse(file).id}-${file.hash}`); }
  collect(referenced: ScheduledFile[]) {
    const keep = new Set(referenced.map(file => basename(this.path(file))));
    this.cleanup = this.cleanup.then(async () => {
      const entries = await readdir(this.directory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      // Unlink only direct children, including symlinks themselves; never walk
      // into directories or follow links outside the attachment directory.
      await Promise.all(entries.filter(entry => !entry.isDirectory() && !keep.has(entry.name)).map(entry => this.deletePath(join(this.directory, entry.name))));
    });
    return this.cleanup;
  }
  private async deletePath(path: string) {
    try { await unlink(path); this.deletions.delete(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.deletions.delete(path); else this.deletions.add(path); }
    if (this.deletions.size && !this.retryTimer && !this.closed) {
      this.retryTimer = setTimeout(() => { this.retryTimer = undefined; void Promise.all([...this.deletions].map(path => this.deletePath(path))); }, 30_000);
      this.retryTimer.unref();
    }
  }
  close() { this.closed = true; clearTimeout(this.retryTimer); }
  async copy(source: string, mime = 'application/octet-stream'): Promise<ScheduledFile> {
    await this.cleanup;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const id = randomUUID(), temp = join(this.directory, `${id}.tmp`), hash = createHash('sha256'); let size = 0;
    const fd = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await fd.stat(); if (!stat.isFile() || stat.size < 1 || stat.size > SCHEDULE_FILE_MAX) throw new Error('Choose one file up to 100 MB.');
      await pipeline(fd.createReadStream({ autoClose: false }), new Transform({ transform(chunk, _encoding, done) {
        size += chunk.length; if (size > SCHEDULE_FILE_MAX) { done(new Error('Choose one file up to 100 MB.')); return; }
        hash.update(chunk); done(null, chunk);
      } }), createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
      const saved = await open(temp, 'r+'); try { await saved.sync(); } finally { await saved.close(); }
      const name = basename(source).slice(0,255), ext = name.split('.').pop()?.toLowerCase();
      const inferred: Record<string,string> = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', mp4:'video/mp4', mov:'video/quicktime', pdf:'application/pdf', txt:'text/plain', mp3:'audio/mpeg', m4a:'audio/mp4', aac:'audio/aac', wav:'audio/wav', ogg:'audio/ogg', opus:'audio/ogg', flac:'audio/flac', webm:'video/webm', oga:'audio/ogg', amr:'audio/amr', weba:'audio/webm', m4b:'audio/mp4', mpga:'audio/mpeg', aif:'audio/aiff', aiff:'audio/aiff' };
      if (mime === 'application/octet-stream') mime = inferred[ext ?? ''] ?? mime;
      const file = scheduledFileSchema.parse({ id, hash: hash.digest('hex'), size, name, mime, kind: mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : INLINE_AUDIO.has(mime.split(';')[0].trim()) ? 'audio' : 'document' });
      await rename(temp, this.path(file));
      if (process.platform !== 'win32') { const dir = await open(this.directory, 'r'); try { await dir.sync(); } finally { await dir.close(); } }
      return file;
    } finally { await fd.close(); await this.deletePath(temp); }
  }
  async remove(file?: ScheduledFile) { if (file) await this.deletePath(this.path(file)); }
  async copyBytes(bytes: Uint8Array, name: string, mime: string) {
    if (bytes.byteLength < 1 || bytes.byteLength > SCHEDULE_FILE_MAX) throw new Error('Choose one file up to 100 MB.');
    await this.cleanup;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temp = join(this.directory, `${randomUUID()}.input`);
    try { await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 }); const file = await this.copy(temp, mime); file.name = basename(name); return scheduledFileSchema.parse(file); }
    finally { await this.deletePath(temp); }
  }
  async saveAs(file: ScheduledFile, destination: string) { const response=await this.response(new Request(this.grant(file))); if(!response.ok) throw new Error('The recording is missing'); await writeFile(destination, new Uint8Array(await response.arrayBuffer())); }
  grant(file: ScheduledFile) {
    const now = Date.now(); for (const [key, grant] of this.grants) if (grant.expires < now) this.grants.delete(key);
    const ticket = randomUUID(); this.grants.set(ticket, { file, expires: now + 60_000 });
    return `${SCHEDULE_SCHEME}://transfer/${ticket}`;
  }
  async response(request: Request, origin = 'https://web.whatsapp.com', preview?: ScheduledFile): Promise<Response> {
    const url = new URL(request.url), ticket = url.pathname.slice(1), grant = url.host === 'preview' && preview?.id === ticket ? { file: preview, expires: Infinity } : url.host === 'transfer' ? this.grants.get(ticket) : undefined;
    if (request.method !== 'GET' || !grant || grant.expires < Date.now()) return new Response(null, { status: 404 });
    if (url.host === 'transfer') this.grants.delete(ticket);
    let fd;
    try {
      fd = await open(this.path(grant.file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await fd.stat(); if (!stat.isFile() || stat.size !== grant.file.size) throw new Error('File changed');
      const hash = createHash('sha256');
      for await (const chunk of fd.createReadStream({ autoClose: false, start: 0 })) hash.update(chunk);
      if (hash.digest('hex') !== grant.file.hash) throw new Error('File changed');
      const stream = fd.createReadStream({ autoClose: true, start: 0 }); fd = undefined;
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers: { 'Content-Type': url.host === 'preview' ? grant.file.mime : 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Length': String(grant.file.size), 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' } });
    } catch { return new Response(null, { status: 404 }); }
    finally { await fd?.close(); }
  }
}
