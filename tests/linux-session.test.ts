import { test, expect } from 'vitest';
import { build } from 'esbuild';
import { spawn, execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { promisify } from 'node:util';

test.skipIf(process.platform !== 'linux')('private pipe sessions keep the same hidden app and disconnect when shown', async () => {
  // CI puts TMPDIR on a noexec tmpfs. This fake executable needs an executable directory.
  const dir = await mkdtemp('/tmp/wa-session-');
  const env = { ...process.env, XDG_RUNTIME_DIR:dir, XDG_CONFIG_HOME:dir, HOME:dir, PATH:dir + ':' + process.env.PATH };
  const app = join(dir, 'whatsapp-companion');
  const ctl = async (...args: string[]) => (await promisify(execFile)(process.execPath, [app+'-ctl', ...args], { env })).stdout.trim();
  try {
    await build({ entryPoints:['linux/session/launcher.mjs'], outfile:app, platform:'node', bundle:true, format:'cjs' });
    await symlink(app, app+'-ctl');
    await symlink('/bin/false', join(dir,'systemd-run'));
    await mkdir(join(dir, 'app'));
    await writeFile(join(dir,'app','whatsapp-companion'), `#!/usr/bin/env node
const fs = require('node:fs');
if (!process.argv.includes('--remote-debugging-pipe')) process.exit(1);
fs.writeSync(5, 'H');
process.on('SIGUSR2', () => fs.writeSync(5, 'V'));
process.on('SIGTERM', () => process.exit());
let pending = '';
new (require('node:net').Socket)({fd:3}).setEncoding('utf8').on('data', chunk => {
  const messages = (pending + chunk).split('\\0');
  pending = messages.pop();
  for (const data of messages) {
    const {id, method, sessionId} = JSON.parse(data);
    const result = method === 'Target.attachToBrowserTarget' ? {sessionId:'fixture'} : {product:'test',targetInfos:[]};
    fs.writeSync(4, JSON.stringify({id, sessionId, result})+'\\0');
  }
});`, {mode:0o700});
    const owner = spawn(process.execPath, [app, '--hidden'], { env, stdio:'inherit' });
    const exit = once(owner, 'exit');
    try {
      await expect.poll(()=>ctl('status')).toMatch(/^Running \d+ hidden$/);
      const running = await ctl('status');
      const port = await ctl('cdp-start');
      const base = 'http://127.0.0.1:' + port;
      const url = base + '/json/version';
      await expect(ctl('cdp-start')).rejects.toThrow('Another agent');
      expect((await fetch(url, {headers:{Origin:'https://example.com'}})).status).toBe(403);
      const info = await (await fetch(url)).json();
      const client = new WebSocket(info.webSocketDebuggerUrl);
      await once(client,'open');
      const response = once(client,'message');
      client.send(JSON.stringify({id:42,method:'Browser.getVersion'}));
      expect(JSON.parse((await response)[0].data)).toMatchObject({id:42,result:{product:'test'}});
      const closed = once(client,'close');
      await ctl('cdp-stop');
      await closed;
      expect(await ctl('status')).toBe(running);
      await expect(fetch(url)).rejects.toThrow();
      const next = await ctl('cdp-start');
      process.kill(Number(running.split(' ')[1]), 'SIGUSR2');
      await expect.poll(()=>ctl('status')).toBe(running.replace('hidden','visible'));
      await expect(fetch('http://127.0.0.1:'+next+'/json/list')).rejects.toThrow();
      await expect(ctl('cdp-start')).rejects.toThrow('visible');
      await ctl('stop');
      expect((await exit)[0]).toBe(0);
    } finally {
      if (owner.exitCode === null) owner.kill();
      await exit;
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
},15000);
