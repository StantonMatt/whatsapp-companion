#!/usr/bin/node
import { spawn, execFileSync } from 'node:child_process';
import { createServer, createConnection } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { lstatSync, readlinkSync, realpathSync, unlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromiumPipe, listen } from './debug.mjs';

const runtime = process.env.XDG_RUNTIME_DIR || '/run/user/' + process.getuid();
const dir = lstatSync(runtime);
if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw Error('Private runtime directory required');
const socket = join(runtime, 'whatsapp-companion.sock');
const launcher = join(dirname(process.argv[1]), 'whatsapp-companion');
const args = process.argv.slice(2);

function launch(executable, argv) {
  if (argv.includes('--hidden')) argv.push('--companion-background');
  const child = spawn(executable, ['--remote-debugging-pipe', ...argv], {
    env: { ...process.env, APPDIR:dirname(executable), APPIMAGE:launcher, COMPANION_LAUNCHER_PID:String(process.pid) },
    stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'pipe', 'pipe']
  });
  const [, , , input, output, visibility] = child.stdio;
  const pipe = chromiumPipe(input, output);
  let hidden = false, ready = false, session, timer, opening = false, generation = 0;
  function revoke() {
    ++generation;
    clearTimeout(timer);
    session?.close();
    session = undefined;
  }
  function close() {
    revoke();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  const control = createServer({ allowHalfOpen:true }, request => {
    request.on('error', () => request.destroy());
    request.setTimeout(30000, () => request.destroy());
    let text = '';
    request.setEncoding('utf8').on('data', chunk => {
      text += chunk;
      if (text.length > 100) request.destroy();
    });
    request.on('end', async () => {
      if (text === 'status') return request.end('Running ' + child.pid + (hidden ? ' hidden' : ' visible') + (session ? ' (agent active)' : ''));
      if (text === 'cdp-stop') { revoke(); return request.end('Agent disconnected'); }
      if (text === 'stop' || text === 'exec-stop ' + process.pid) {
        child.once('exit', () => request.end('Companion stopped'));
        close();
        return;
      }
      if (text.startsWith('exec-stop ')) return request.end('Other instance');
      const match = /^cdp-start (\d{1,5})$/.exec(text);
      if (!match || Number(match[1]) > 65535) return request.end('Error: Invalid command or port');
      if (!hidden) return request.end('Error: Companion is visible. Wait for it to return to the tray.');
      if (session || opening) return request.end('Error: Another agent session is active');
      const ticket = generation;
      opening = true;
      try {
        const next = await listen(pipe, Number(match[1]));
        if (ticket !== generation || request.destroyed) {
          next.close();
          return request.end('Error: Session cancelled');
        }
        session = next;
        timer = setTimeout(revoke, 30 * 60_000);
        request.end(String(session.port));
      } catch { request.end('Error: Cannot open a local debugging port'); }
      finally { opening = false; }
    });
  });
  // Only the instance that acquired Electron's single-instance lock reports
  // visibility. A second app-menu launch must never replace its control socket.
  visibility.on('data', bytes => {
    for (const state of bytes.toString()) {
      hidden = state === 'H';
      if (!hidden) revoke();
    }
    if (ready) return;
    ready = true;
    try { unlinkSync(socket); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    control.listen(socket);
  });
  const disconnected = () => { hidden = false; revoke(); };
  for (const channel of [visibility, input, output]) {
    channel.on('error', disconnected);
    channel.on('close', disconnected);
  }
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
  child.on('exit', code => {
    disconnected();
    control.close();
    process.exitCode = code ?? 1;
  });
}

function command(text) {
  return new Promise((resolve, reject) => {
    let data = '';
    const connection = createConnection(socket, () => connection.end(text));
    connection.setTimeout(30000, () => connection.destroy(Error('Control timed out')));
    connection.on('error', reject);
    connection.setEncoding('utf8').on('data', chunk => { data += chunk; });
    connection.on('end', () => {
      if (data && !data.startsWith('Error:')) resolve(data);
      else reject(Error(data || 'Control disconnected'));
    });
  });
}

async function status() {
  try { return await command('status'); }
  catch (error) {
    if (!['ECONNREFUSED','ENOENT'].includes(error.code)) throw error;
  }
}

async function ctl([action, value]) {
  const running = await status();
  if (action === 'status') return running || 'Not running under the session launcher';
  if (action === 'exec-stop') {
    // An in-place upgrade can leave a running AppImage until its next normal exit.
    if (value && /^[1-9]\d*$/.test(value)) {
      let exe;
      try { exe = readlinkSync('/proc/' + value + '/exe'); } catch { return ''; }
      if (/^\/tmp\/\.mount_Whats[^/]+\/whatsapp-companion$/.test(exe)) {
        execFileSync(launcher + '-ctl.appimage', [action, value]);
        return '';
      }
      if (running) return command('exec-stop ' + value);
    }
    return '';
  }
  if (action === 'cdp-stop') return running ? command(action) : 'No session';
  if (action === 'stop') return running ? command(action) : 'Already stopped';
  if (!['start','restart','cdp-start'].includes(action)) throw Error('Use start, stop, restart, status, cdp-start [PORT] or cdp-stop');
  if (action === 'cdp-start' && value !== undefined && (!/^\d{1,5}$/.test(value) || Number(value) > 65535)) throw Error('Invalid port');
  if (action === 'restart' && running) await command('stop');
  if (!running || action === 'restart') {
    // Never open a second instance over an older, unmanaged user session.
    const config = process.env.XDG_CONFIG_HOME || join(process.env.HOME,'.config');
    try {
      const lock = readlinkSync(join(config,'WhatsApp Companion','SingletonLock'));
      process.kill(Number(lock.slice(lock.lastIndexOf('-')+1)),0);
      throw Error('Another Companion instance is running');
    } catch (error) { if (!['ENOENT','ESRCH'].includes(error.code)) throw error; }
    execFileSync('systemd-run',['--user','--quiet','--collect','-p','KillMode=mixed','--',launcher,'--hidden']);
    for (let n=0; n<150 && !await status(); ++n) await delay(200);
  }
  return command(action === 'cdp-start' ? 'cdp-start ' + (value ?? '0') : 'status');
}

if (basename(process.argv[1]) === 'whatsapp-companion-ctl') {
  ctl(args).then(result => { if (result) console.log(result); }).catch(error => { console.error(error.message); process.exitCode = 1; });
} else {
  launch(join(dirname(realpathSync(process.argv[1])),'app','whatsapp-companion'), args.filter(arg => ['--hidden','--relaunched-after-stall'].includes(arg)));
}
